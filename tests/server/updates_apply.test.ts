import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GitUpdateManager, LiveEventBus } from '../../server/updates.ts';

/**
 * Runs applyUpdate() for real against a throwaway git remote + checkout.
 * The fixture app's "build" imports a local `file:` dev dependency, so npm works offline.
 */
describe('GitUpdateManager.applyUpdate against a real git remote', () => {
  let root: string;
  let author: string;
  let host: string;
  let restarts: { count: number };
  let updates: GitUpdateManager;
  let savedEnv: Record<string, string | undefined>;

  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
      cwd,
      encoding: 'utf8',
    }).trim();
  const npm = (cwd: string, ...args: string[]) =>
    execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', args, {
      cwd,
      shell: process.platform === 'win32',
      stdio: 'pipe',
    });

  const writeApp = (files: Record<string, string>) => {
    for (const [rel, body] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(author, rel)), { recursive: true });
      fs.writeFileSync(path.join(author, rel), body);
    }
  };
  const pkg = (devDependencies: Record<string, string>) =>
    JSON.stringify({ name: 'fixture', version: '1.0.0', type: 'module', scripts: { build: 'node build.mjs' }, devDependencies });
  const buildScript = (label: string, extra = '') =>
    `import fs from 'node:fs';\n${extra}\nfs.rmSync('dist', { recursive: true, force: true });\nfs.mkdirSync('dist');\nfs.writeFileSync('dist/index.html', '${label}');\n`;
  const release = (message: string) => {
    npm(author, 'install', '--package-lock-only', '--no-audit', '--no-fund');
    git(author, 'add', '-A');
    git(author, 'commit', '-q', '-m', message);
    git(author, 'push', '-q', 'origin', 'main');
    return git(author, 'rev-parse', 'HEAD');
  };
  const servedBuild = () => fs.readFileSync(path.join(host, 'dist', 'index.html'), 'utf8');

  beforeEach(() => {
    savedEnv = { NODE_ENV: process.env.NODE_ENV, BITS_GIT_BRANCH: process.env.BITS_GIT_BRANCH };
    process.env.NODE_ENV = 'production'; // what the Docker host runs with
    delete process.env.BITS_GIT_BRANCH;

    root = fs.mkdtempSync(path.join(os.tmpdir(), 'bits-update-test-'));
    const remote = path.join(root, 'remote.git');
    author = path.join(root, 'author');
    host = path.join(root, 'host');
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
    execFileSync('git', ['init', '-q', '-b', 'main', author]);
    git(author, 'remote', 'add', 'origin', remote);
    writeApp({ '.gitignore': 'node_modules/\ndist/\n', 'package.json': pkg({}), 'build.mjs': buildScript('v1') });
    release('v1');
    execFileSync('git', ['clone', '-q', remote, host]);
    npm(host, 'ci', '--no-audit', '--no-fund');
    npm(host, 'run', 'build');

    // Own object per test: an earlier test's delayed restart timer must not count here.
    const ownRestarts = { count: 0 };
    restarts = ownRestarts;
    updates = new GitUpdateManager({
      repoDir: host,
      version: '1.0.0',
      bus: new LiveEventBus('1.0.0'),
      getBusyReasons: () => [],
      onGracefulRestart: async () => {
        ownRestarts.count += 1;
      },
    });
  });

  afterEach(() => {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('installs a newly added build dependency before building', async () => {
    writeApp({
      'greeting/package.json': JSON.stringify({ name: 'greeting', version: '1.0.0', type: 'module', main: 'index.js' }),
      'greeting/index.js': 'export default "v2 with greeting";\n',
      'package.json': pkg({ greeting: 'file:./greeting' }),
      'build.mjs': `import greeting from 'greeting';\n${buildScript('unused').replace("'unused'", 'greeting')}`,
    });
    const sha = release('v2 adds a dependency');

    const result = await updates.applyUpdate();
    await new Promise((r) => setTimeout(r, 900)); // longer than the restart delay

    expect(result.message).toContain('Pulled latest git commit');
    expect(result.status).toBe(200);
    expect(git(host, 'rev-parse', 'HEAD')).toBe(sha);
    expect(servedBuild()).toBe('v2 with greeting');
    expect(restarts.count).toBe(1);
  }, 60_000);

  it('goes back to the previous commit and build when the new one does not build', async () => {
    const goodSha = git(host, 'rev-parse', 'HEAD');
    writeApp({ 'build.mjs': `${buildScript('half-built v2')}throw new Error('broken release');\n` });
    release('v2 is broken');

    const result = await updates.applyUpdate();
    await new Promise((r) => setTimeout(r, 900)); // longer than the restart delay

    expect(result.ok).toBe(false);
    expect(result.status).toBe(500);
    expect(git(host, 'rev-parse', 'HEAD')).toBe(goodSha);
    expect(git(host, 'status', '--porcelain')).toBe('');
    expect(servedBuild()).toBe('v1');
    expect(restarts.count).toBe(0);
  }, 60_000);
});
