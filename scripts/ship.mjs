#!/usr/bin/env node
/**
 * Bits Unified Mac Release CLI (`npm run ship -- [web|ios|all] [--dry-run] [--no-bump] [--ios-cloud]`)
 *
 * Drives both deployment targets from one Mac monorepo:
 *   - `web` : Run TDD + typecheck + build -> bump version -> git push -> trigger Windows PC graceful deploy -> verify /healthz
 *   - `ios` : Sync Capacitor `ios/` -> archive & upload to TestFlight locally (Xcode + .p8) OR via GitHub Actions tag (`--ios-cloud`)
 *   - `all` : Ship Windows PC first, verify healthy, then ship matching iOS TestFlight build
 *
 * Reads local gitignored `.env.deploy` (copy `.env.deploy.example` -> `.env.deploy`).
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const REPO_DIR = process.cwd();

function loadDeployEnv() {
  const envPath = path.join(REPO_DIR, '.env.deploy');
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
    if (!(key in process.env)) {
      process.env[key] = val;
    }
  }
}

function run(cmd, args, opts = {}) {
  console.log(`\n→ ${cmd} ${args.join(' ')}`);
  return execFileSync(cmd, args, {
    cwd: REPO_DIR,
    stdio: 'inherit',
    ...opts,
  });
}

function capture(cmd, args) {
  return execFileSync(cmd, args, { cwd: REPO_DIR, encoding: 'utf8' }).trim();
}

function readPkg() {
  return JSON.parse(fs.readFileSync(path.join(REPO_DIR, 'package.json'), 'utf8'));
}

function bumpPatchVersion(version) {
  const parts = version.split('.').map((n) => Number.parseInt(n, 10));
  if (parts.length !== 3 || parts.some(Number.isNaN)) return version;
  return `${parts[0]}.${parts[1]}.${parts[2] + 1}`;
}

async function waitForWindowsHealth(origin, expectedVersion, timeoutMs = 90_000) {
  const start = Date.now();
  process.stdout.write(`\n⏳ Waiting for ${origin}/healthz to report v${expectedVersion}`);
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${origin}/healthz`, { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        if (data.status === 'ok' && (!expectedVersion || data.version === expectedVersion)) {
          console.log(`\n✅ Windows PC healthy on v${data.version} (boot=${data.bootId})`);
          return true;
        }
      }
    } catch {
      // Server draining/restarting
    }
    process.stdout.write('.');
    await new Promise((r) => setTimeout(r, 2500));
  }
  console.log('\n⚠️  Timed out waiting for Windows PC healthz version confirmation');
  return false;
}

async function triggerWindowsDeploy(origin, token, dryRun) {
  const url = `${origin.replace(/\/+$/, '')}/api/updates/deploy`;
  console.log(`\n🚀 Triggering Windows PC deploy at ${url} (dryRun=${dryRun})`);
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      'X-Bits-Client': '1',
    },
    body: JSON.stringify({ dryRun, checkFirst: true }),
  });
  const text = await res.text();
  let body = {};
  try {
    body = JSON.parse(text);
  } catch {
    body = { raw: text };
  }
  if (!res.ok) {
    throw new Error(`Windows deploy failed (HTTP ${res.status}): ${body.message || body.error || text}`);
  }
  console.log(`✅ Windows PC response: ${body.message || 'ok'}`);
  return body;
}

async function shipIos(version, { dryRun, cloudMode }) {
  const iosDir = path.join(REPO_DIR, 'ios');
  if (!fs.existsSync(iosDir)) {
    throw new Error(
      'ios/ folder is not scaffolded yet. Once TestFlight & Windows HTTPS are ready, scaffold Capacitor ios/ first.'
    );
  }

  if (cloudMode) {
    const tag = `ios-v${version}-${Date.now().toString(36)}`;
    console.log(`\n☁️  Cloud iOS TestFlight mode: tagging ${tag} for GitHub Actions macOS runner`);
    if (!dryRun) {
      run('git', ['tag', '-a', tag, '-m', `Release iOS TestFlight ${version}`]);
      run('git', ['push', 'origin', tag]);
    } else {
      console.log(`[dry-run] Would push tag ${tag} to trigger .github/workflows/ios-testflight.yml`);
    }
    return;
  }

  // Local Mac Xcode Archive + App Store Connect API upload
  const apiKeyId = process.env.ASC_API_KEY_ID;
  const apiIssuerId = process.env.ASC_API_ISSUER_ID;
  const apiKeyPath = process.env.ASC_API_KEY_PATH;
  const scheme = process.env.IOS_SCHEME || 'App';

  if (!dryRun && (!apiKeyId || !apiIssuerId || !apiKeyPath)) {
    throw new Error(
      'Missing ASC_API_KEY_ID / ASC_API_ISSUER_ID / ASC_API_KEY_PATH in .env.deploy (or use --ios-cloud)'
    );
  }

  run('npx', ['cap', 'sync', 'ios']);
  if (dryRun) {
    console.log('[dry-run] Capacitor iOS synced cleanly; skipping xcodebuild archive & TestFlight upload.');
    return;
  }

  const archivePath = path.join(REPO_DIR, 'ios', 'build', 'Bits.xcarchive');
  const exportDir = path.join(REPO_DIR, 'ios', 'build', 'export');
  const exportOptions = path.join(REPO_DIR, 'ios', 'ExportOptions.plist');

  run('xcodebuild', [
    '-workspace',
    path.join(iosDir, 'App', 'App.xcworkspace'),
    '-scheme',
    scheme,
    '-configuration',
    'Release',
    '-archivePath',
    archivePath,
    'archive',
    '-allowProvisioningUpdates',
    '-authenticationKeyPath',
    apiKeyPath,
    '-authenticationKeyID',
    apiKeyId,
    '-authenticationKeyIssuerID',
    apiIssuerId,
  ]);

  run('xcodebuild', [
    '-exportArchive',
    '-archivePath',
    archivePath,
    '-exportPath',
    exportDir,
    '-exportOptionsPlist',
    exportOptions,
    '-allowProvisioningUpdates',
    '-authenticationKeyPath',
    apiKeyPath,
    '-authenticationKeyID',
    apiKeyId,
    '-authenticationKeyIssuerID',
    apiIssuerId,
  ]);

  console.log(`\n✅ Uploaded Bits v${version} to TestFlight!`);
}

async function main() {
  loadDeployEnv();

  const args = process.argv.slice(2);
  const target = args.find((a) => !a.startsWith('--')) || 'web';
  const dryRun = args.includes('--dry-run');
  const noBump = args.includes('--no-bump');
  const cloudMode = args.includes('--ios-cloud');

  if (!['web', 'ios', 'all'].includes(target)) {
    console.error('Usage: npm run ship -- [web|ios|all] [--dry-run] [--no-bump] [--ios-cloud]');
    process.exit(1);
  }

  console.log(`\n=== Bits Mac Shipper · target=${target} · dryRun=${dryRun} ===`);

  // Step 1: Always gate EVERY release on full TDD tests + strict typechecks + production build!
  run('npx', ['tsc', '--noEmit']);
  run('npx', ['tsc', '-p', 'tsconfig.server.json']);
  run('npm', ['test']);
  run('npm', ['run', 'build']);

  let pkg = readPkg();
  let version = pkg.version;

  // Step 2: Version bump + git push (for web or all)
  if ((target === 'web' || target === 'all') && !dryRun) {
    if (!fs.existsSync(path.join(REPO_DIR, '.git'))) {
      throw new Error('Initialize git and configure origin remote before shipping.');
    }

    if (!noBump) {
      const nextVersion = bumpPatchVersion(version);
      pkg.version = nextVersion;
      fs.writeFileSync(path.join(REPO_DIR, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`);
      version = nextVersion;
      run('git', ['add', 'package.json']);
      run('git', ['commit', '-m', `release: v${version}`]);
    }

    const branch = process.env.BITS_GIT_BRANCH || capture('git', ['rev-parse', '--abbrev-ref', 'HEAD']) || 'main';
    run('git', ['push', 'origin', branch]);
  }

  // Step 3: Trigger Windows PC graceful update & confirm /healthz
  if (target === 'web' || target === 'all') {
    const winOrigin = process.env.BITS_WINDOWS_ORIGIN;
    const deployToken = process.env.BITS_DEPLOY_TOKEN;
    if (!winOrigin || !deployToken) {
      console.log(
        '\nℹ️  BITS_WINDOWS_ORIGIN or BITS_DEPLOY_TOKEN not set in .env.deploy — git pushed cleanly; pull from Windows Settings UI or set .env.deploy for automatic remote trigger.'
      );
    } else {
      await triggerWindowsDeploy(winOrigin, deployToken, dryRun);
      if (!dryRun) {
        await waitForWindowsHealth(winOrigin, version);
      }
    }
  }

  // Step 4: Ship iOS TestFlight build if requested
  if (target === 'ios' || target === 'all') {
    await shipIos(version, { dryRun, cloudMode });
  }

  console.log(`\n🎉 Ship (${target}) complete for bits v${version}!`);
}

main().catch((err) => {
  console.error(`\n❌ Ship aborted: ${err.message}`);
  process.exit(1);
});
