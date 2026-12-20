import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface LiveEvent {
  seq: number;
  type: string;
  at: number;
  payload?: Record<string, unknown>;
  /** People whose doing this is, for the filter only: whoever cannot see them must not hear of it. Never sent. */
  involves?: string[];
}

/**
 * In-memory live event bus (GC Hub pattern: zero SQLite queries on /api/live!).
 */
export class LiveEventBus {
  readonly bootId: string;
  readonly version: string;
  readonly startedAt: number;
  private seq = 0;
  private ring: LiveEvent[] = [];
  private readonly maxRing = 1000;

  constructor(version: string) {
    this.bootId = crypto.randomBytes(6).toString('hex');
    this.version = version;
    this.startedAt = Date.now();
  }

  publish(type: string, payload?: Record<string, unknown>, involves?: string[]): LiveEvent {
    this.seq += 1;
    const ev: LiveEvent = { seq: this.seq, type, at: Date.now(), payload, involves };
    this.ring.push(ev);
    if (this.ring.length > this.maxRing) {
      this.ring.shift();
    }
    return ev;
  }

  since(
    sinceParam?: string,
    filter?: (ev: LiveEvent) => boolean
  ): {
    bootId: string;
    version: string;
    seq: number;
    reset: boolean;
    events: LiveEvent[];
  } {
    if (!sinceParam) {
      return {
        bootId: this.bootId,
        version: this.version,
        seq: this.seq,
        reset: false,
        events: [],
      };
    }

    const [clientBoot, seqStr] = sinceParam.split(':');
    const clientSeq = Number.parseInt(seqStr ?? '0', 10);
    if (clientBoot !== this.bootId || Number.isNaN(clientSeq)) {
      return {
        bootId: this.bootId,
        version: this.version,
        seq: this.seq,
        reset: true,
        events: [],
      };
    }

    const oldestSeq = this.ring[0]?.seq ?? this.seq + 1;
    if (clientSeq < oldestSeq - 1) {
      return {
        bootId: this.bootId,
        version: this.version,
        seq: this.seq,
        reset: true,
        events: [],
      };
    }

    const rawEvents = this.ring.filter((e) => e.seq > clientSeq);
    return {
      bootId: this.bootId,
      version: this.version,
      seq: this.seq,
      reset: false,
      events: (filter ? rawEvents.filter(filter) : rawEvents).map(({ involves: _internal, ...ev }) => ev),
    };
  }
}

export interface UpdateStatusSnapshot {
  currentVersion: string;
  currentSha: string | null;
  branch: string | null;
  dirty: boolean;
  updateAvailable: boolean;
  commitsBehind: number;
  remoteSha: string | null;
  repoAuthMode: 'public-or-default' | 'github-token' | 'ssh-deploy-key';
  lastCheckedAt: number | null;
  lastError: string | null;
  busy: string[];
  blocking: string[];
  updateInProgress: boolean;
}

function sanitizeGitError(raw: string): string {
  return raw
    .replace(/Authorization:\s*(?:Basic|Bearer)\s+\S+/gi, 'Authorization: [REDACTED]')
    .replace(/x-access-token:[^\s@'"]+/gi, 'x-access-token:[REDACTED]')
    .replace(/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]+\b/g, '[REDACTED_TOKEN]')
    .replace(/\bgithub_pat_[A-Za-z0-9_]+\b/g, '[REDACTED_TOKEN]')
    .slice(0, 180);
}

function isSafeBranchName(branch: string): boolean {
  if (!branch || branch === 'HEAD' || branch.startsWith('-') || branch.includes('..')) {
    return false;
  }
  return /^[A-Za-z0-9][A-Za-z0-9._/-]{0,120}$/.test(branch);
}

/**
 * GC Hub-style Graceful Internal Git Update Manager (Hardened):
 * - Passes GITHUB_TOKEN strictly via GIT_CONFIG_* env vars (NEVER in argv / ps / error strings! Fixes C4).
 * - Synchronous lock + blocking tier prevents double-apply even with force=true (fixes M3).
 * - Cross-platform build command works on macOS, Linux, and Windows Docker / native Windows.
 */
export class GitUpdateManager {
  private repoDir: string;
  private version: string;
  private bus: LiveEventBus;
  private getBusyReasons: () => string[];
  private getBlockingReasons: () => string[];
  private onGracefulRestart?: () => Promise<void>;
  private buildTimeoutMs: number;

  private updateInProgress = false;
  private lastCheckedAt: number | null = null;
  private lastError: string | null = null;
  private cachedRemoteSha: string | null = null;
  private cachedCommitsBehind = 0;

  constructor(opts: {
    repoDir: string;
    version: string;
    bus: LiveEventBus;
    getBusyReasons: () => string[];
    getBlockingReasons?: () => string[];
    onGracefulRestart?: () => Promise<void>;
    buildTimeoutMs?: number;
  }) {
    this.repoDir = opts.repoDir;
    this.version = opts.version;
    this.bus = opts.bus;
    this.getBusyReasons = opts.getBusyReasons;
    this.getBlockingReasons = opts.getBlockingReasons ?? (() => []);
    this.onGracefulRestart = opts.onGracefulRestart;
    this.buildTimeoutMs = opts.buildTimeoutMs ?? 120_000;
  }

  private getRepoAuthMode(): UpdateStatusSnapshot['repoAuthMode'] {
    if (process.env.GIT_SSH_COMMAND) return 'ssh-deploy-key';
    if (process.env.GITHUB_TOKEN || process.env.GH_TOKEN) return 'github-token';
    return 'public-or-default';
  }

  private buildGitEnv(): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
    const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
    if (token) {
      // Ephemeral basic auth header via GIT_CONFIG_* env vars — NEVER enters argv or .git/config!
      const basic = Buffer.from(`x-access-token:${token}`).toString('base64');
      env.GIT_CONFIG_COUNT = '1';
      env.GIT_CONFIG_KEY_0 = 'http.extraHeader';
      env.GIT_CONFIG_VALUE_0 = `Authorization: Basic ${basic}`;
    }
    return env;
  }

  private async runGit(args: string[], timeoutMs = 15000): Promise<string> {
    const { stdout } = await execFileAsync('git', args, {
      cwd: this.repoDir,
      timeout: timeoutMs,
      env: this.buildGitEnv(),
    });
    return stdout.trim();
  }

  private runNpm(args: string[], timeoutMs: number): Promise<void> {
    const isWin = process.platform === 'win32';
    return new Promise((resolve, reject) => {
      // Own process group: npm does not pass a kill on to the build it started, and a build that
      // outlives its timeout would write its dist/ over the one rollBackTo() restored.
      const child = spawn(isWin ? 'npm.cmd' : 'npm', args, {
        cwd: this.repoDir,
        shell: isWin,
        detached: !isWin,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stderr = '';
      let timedOut = false;
      child.stdout.resume();
      child.stderr.on('data', (chunk: Buffer) => {
        if (stderr.length < 4000) stderr += chunk.toString();
      });
      const timer = setTimeout(() => {
        timedOut = true;
        if (isWin || !child.pid) child.kill('SIGKILL');
        else process.kill(-child.pid, 'SIGKILL');
      }, timeoutMs);
      child.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (code === 0) resolve();
        else if (timedOut) reject(new Error(`Timed out: npm ${args.join(' ')}`));
        else reject(new Error(`Command failed: npm ${args.join(' ')}\n${stderr}`));
      });
    });
  }

  /** `--include=dev` because vite/tsx are dev dependencies and the Docker host sets NODE_ENV=production. */
  private installDependencies(): Promise<void> {
    return this.runNpm(['ci', '--include=dev', '--no-audit', '--no-fund'], 300000);
  }

  /** Also true when package.json changed without its lockfile: `npm ci` then rejects the release. */
  private async dependenciesChangedSince(sha: string): Promise<boolean> {
    const lockfile = await this.runGit(['diff', '--name-only', sha, 'HEAD', '--', 'package-lock.json'], 5000);
    if (lockfile !== '') return true;
    const declaredAt = async (rev: string) => {
      const pkg = JSON.parse(await this.runGit(['show', `${rev}:package.json`], 5000));
      return JSON.stringify([pkg.dependencies, pkg.devDependencies, pkg.optionalDependencies]);
    };
    return (await declaredAt(sha)) !== (await declaredAt('HEAD'));
  }

  private backupDist(): string {
    const backup = fs.mkdtempSync(path.join(os.tmpdir(), 'bits-dist-'));
    const dist = path.join(this.repoDir, 'dist');
    if (fs.existsSync(dist)) fs.cpSync(dist, backup, { recursive: true });
    return backup;
  }

  /** Only called after applyUpdate() verified a clean tree, so the hard reset cannot discard local work. */
  private async rollBackTo(sha: string, distBackup: string): Promise<void> {
    const reinstall = await this.dependenciesChangedSince(sha);
    await this.runGit(['reset', '--hard', sha], 15000);
    const dist = path.join(this.repoDir, 'dist');
    fs.rmSync(dist, { recursive: true, force: true });
    fs.cpSync(distBackup, dist, { recursive: true });
    if (reinstall) await this.installDependencies();
  }

  private get updateMarkerPath(): string {
    return path.join(this.repoDir, '.git', 'bits-update');
  }

  /**
   * Tells docker/entrypoint.sh what to do if the container restarts now:
   * `applying` = go back to previousSha, `trial` = start the new version once, then go back.
   */
  private markUpdate(state: 'applying' | 'trial', previousSha: string): void {
    fs.writeFileSync(`${this.updateMarkerPath}.tmp`, `${state} ${previousSha}\n`);
    fs.renameSync(`${this.updateMarkerPath}.tmp`, this.updateMarkerPath);
  }

  /** Call once the server is listening: the running version works, so stop offering to go back. */
  confirmStarted(): void {
    if (fs.existsSync(this.updateMarkerPath)) fs.rmSync(this.updateMarkerPath);
  }

  private hasGitRepo(): boolean {
    return fs.existsSync(path.join(this.repoDir, '.git'));
  }

  async getStatus(): Promise<UpdateStatusSnapshot> {
    let currentSha: string | null = null;
    let branch: string | null = null;
    let dirty = false;

    if (this.hasGitRepo()) {
      try {
        currentSha = (await this.runGit(['rev-parse', '--short', 'HEAD'], 3000)) || null;
        branch = (await this.runGit(['rev-parse', '--abbrev-ref', 'HEAD'], 3000)) || null;
        const porcelain = await this.runGit(['status', '--porcelain'], 3000);
        dirty = porcelain.length > 0;
      } catch {
        // Non-fatal if git isn't initialized yet
      }
    }

    const busy = [...this.getBusyReasons()];
    if (dirty) busy.push('Uncommitted local git changes');

    const blocking = [...this.getBlockingReasons()];
    if (this.updateInProgress) blocking.push('Update already in progress');

    return {
      currentVersion: this.version,
      currentSha,
      branch,
      dirty,
      updateAvailable: this.cachedCommitsBehind > 0,
      commitsBehind: this.cachedCommitsBehind,
      remoteSha: this.cachedRemoteSha,
      repoAuthMode: this.getRepoAuthMode(),
      lastCheckedAt: this.lastCheckedAt,
      lastError: this.lastError,
      busy,
      blocking,
      updateInProgress: this.updateInProgress,
    };
  }

  async checkForUpdates(): Promise<UpdateStatusSnapshot> {
    const now = Date.now();
    if (this.lastCheckedAt && now - this.lastCheckedAt < 10_000) {
      return this.getStatus();
    }
    this.lastCheckedAt = now;
    this.lastError = null;

    if (!this.hasGitRepo()) {
      this.lastError = 'Not a git checkout yet (initialize git remote to enable updates)';
      return this.getStatus();
    }

    try {
      const rawBranch =
        process.env.BITS_GIT_BRANCH || (await this.runGit(['rev-parse', '--abbrev-ref', 'HEAD'])) || 'main';
      if (!isSafeBranchName(rawBranch)) {
        throw new Error('Unsupported or detached git branch');
      }
      await this.runGit(['fetch', 'origin', '--', rawBranch], 15000);
      const countStr = await this.runGit(['rev-list', '--count', `HEAD..origin/${rawBranch}`], 5000);
      const behind = Number.parseInt(countStr, 10) || 0;
      const remoteSha = await this.runGit(['rev-parse', '--short', `origin/${rawBranch}`], 5000);

      this.cachedCommitsBehind = behind;
      this.cachedRemoteSha = remoteSha;

      if (behind > 0) {
        this.bus.publish('hub.update_available', {
          commitsBehind: behind,
          remoteSha,
        });
      }
    } catch (err: unknown) {
      this.lastError = sanitizeGitError(
        err instanceof Error ? err.message : 'Failed to check git remote'
      );
    }

    return this.getStatus();
  }

  async applyUpdate(opts?: { dryRun?: boolean; force?: boolean }): Promise<{
    ok: boolean;
    status: number;
    mode?: 'dry-run' | 'updated';
    message: string;
    snapshot: UpdateStatusSnapshot;
  }> {
    if (opts?.dryRun) {
      const snapshot = await this.getStatus();
      return {
        ok: true,
        status: 200,
        mode: 'dry-run',
        message: snapshot.updateAvailable
          ? `Ready to pull ${snapshot.commitsBehind} commit(s) and rebuild`
          : 'Already up to date',
        snapshot,
      };
    }

    // Synchronous lock before ANY await so concurrent applyUpdate calls can never race (fixes M3!)
    if (this.updateInProgress) {
      return {
        ok: false,
        status: 409,
        message: 'Blocked: Update already in progress',
        snapshot: await this.getStatus(),
      };
    }
    this.updateInProgress = true;

    try {
      // Check blocking/dirty/busy before running git pull (exclude our own in-progress lock!)
      const externalBlocking = this.getBlockingReasons();
      if (externalBlocking.length > 0) {
        return {
          ok: false,
          status: 409,
          message: `Blocked: ${externalBlocking.join(', ')}`,
          snapshot: await this.getStatus(),
        };
      }

      if (!this.hasGitRepo()) {
        return {
          ok: false,
          status: 400,
          message: 'No .git repository configured',
          snapshot: await this.getStatus(),
        };
      }

      const porcelain = await this.runGit(['status', '--porcelain'], 3000);
      if (porcelain.length > 0) {
        return {
          ok: false,
          status: 409,
          message: 'Working tree has uncommitted changes — commit or stash before pulling updates',
          snapshot: await this.getStatus(),
        };
      }

      const busy = this.getBusyReasons();
      if (busy.length > 0 && !opts?.force) {
        return {
          ok: false,
          status: 409,
          message: `Busy: ${busy.join(', ')}`,
          snapshot: await this.getStatus(),
        };
      }

      const currentBranch = (await this.runGit(['rev-parse', '--abbrev-ref', 'HEAD'], 3000)) || 'main';
      const branch = process.env.BITS_GIT_BRANCH || currentBranch;
      if (!isSafeBranchName(branch)) {
        return {
          ok: false,
          status: 400,
          message: 'Unsupported or detached git branch',
          snapshot: await this.getStatus(),
        };
      }

      const previousSha = await this.runGit(['rev-parse', 'HEAD'], 3000);
      const distBackup = this.backupDist();
      this.markUpdate('applying', previousSha);
      try {
        this.bus.publish('hub.updating', { stage: 'git-pull' });
        await this.runGit(['pull', '--ff-only', 'origin', '--', branch], 30000);

        if (await this.dependenciesChangedSince(previousSha)) {
          this.bus.publish('hub.updating', { stage: 'installing' });
          await this.installDependencies();
        }

        this.bus.publish('hub.updating', { stage: 'building' });
        await this.runNpm(['run', 'build'], this.buildTimeoutMs);
        this.markUpdate('trial', previousSha);
      } catch (err: unknown) {
        // Never leave a release that does not build checked out: the next restart would boot it.
        // If going back fails too, the marker stays and the entrypoint finishes the job on restart.
        await this.rollBackTo(previousSha, distBackup);
        fs.rmSync(this.updateMarkerPath, { force: true });
        throw err;
      } finally {
        fs.rmSync(distBackup, { recursive: true, force: true });
      }

      this.cachedCommitsBehind = 0;
      this.bus.publish('hub.update_ready', { message: 'New version built — restarting cleanly' });

      if (this.onGracefulRestart) {
        setTimeout(() => {
          void this.onGracefulRestart?.();
        }, 600);
      }

      return {
        ok: true,
        status: 200,
        mode: 'updated',
        message: 'Pulled latest git commit, rebuilt bundle, and scheduled graceful restart',
        snapshot: await this.getStatus(),
      };
    } catch (err: unknown) {
      this.lastError = sanitizeGitError(err instanceof Error ? err.message : 'Update failed');
      return {
        ok: false,
        status: 500,
        message: this.lastError,
        snapshot: await this.getStatus(),
      };
    } finally {
      this.updateInProgress = false;
    }
  }
}
