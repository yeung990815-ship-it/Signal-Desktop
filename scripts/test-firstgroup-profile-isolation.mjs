import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';

const require = createRequire(import.meta.url);
const scriptPath = fileURLToPath(import.meta.url);
const repositoryRoot = resolve(dirname(scriptPath), '..');
const profileModuleUrl = pathToFileURL(
  join(repositoryRoot, 'ts', 'util', 'firstGroupProfile.std.ts')
).href;
let launchCounter = 0;

function normalizedPath(value) {
  return resolve(value).replaceAll('\\', '/').toLowerCase();
}

function createElectronHarnessSource() {
  return [
    "import { app } from 'electron';",
    "import { mkdirSync, writeFileSync } from 'node:fs';",
    'const profileModuleUrl = ' + JSON.stringify(profileModuleUrl) + ';',
    'const statusFile = process.env.FIRSTGROUP_PROFILE_SMOKE_STATUS_FILE;',
    "function report(stage, details = {}) { writeFileSync(statusFile, JSON.stringify({ stage, ...details }), 'utf8'); }",
    'try {',
    "  report('script-started', { argv: process.argv });",
    '  const { getFirstGroupProfile, getFirstGroupProfileUserDataPath } = await import(profileModuleUrl);',
    '  const profile = getFirstGroupProfile(process.argv);',
    '  const appDataRoot = process.env.FIRSTGROUP_PROFILE_SMOKE_ROOT;',
    "  if (!profile || !appDataRoot) throw new Error('Missing profile ID or temporary appData root.');",
    "  app.setPath('appData', appDataRoot);",
    "  const userDataPath = getFirstGroupProfileUserDataPath(app.getPath('appData'), profile);",
    '  mkdirSync(userDataPath, { recursive: true });',
    "  app.setPath('userData', userDataPath);",
    '  const gotLock = app.requestSingleInstanceLock();',
    '  const payload = { profile, userDataPath: app.getPath(\\'userData\\'), gotLock, pid: process.pid };',
    "  if (!gotLock) { report('lock-rejected', payload); app.exit(23); }",
    '  else {',
    "    report('lock-acquired', payload);",
    "    const readyTimeout = setTimeout(() => { report('ready-timeout', payload); app.exit(124); }, 30000);",
    '    await app.whenReady();',
    '    clearTimeout(readyTimeout);',
    "    report('ready', payload);",
    "    const holdMs = Number(process.env.FIRSTGROUP_PROFILE_SMOKE_HOLD_MS || '120000');",
    '    setTimeout(() => app.exit(0), Math.max(5000, Math.min(holdMs, 120000)));',
    '  }',
    '} catch (error) {',
    "  report('failed', { message: String(error), stack: error && error.stack });",
    '  app.exit(1);',
    '}',
  ].join('\\n');
}

async function readStatus(statusFile) {
  try {
    return JSON.parse(await readFile(statusFile, 'utf8'));
  } catch {
    return undefined;
  }
}

function startProfile(electronPath, harnessDir, root, profile, holdMs) {
  const statusFile = join(root, 'status-' + profile + '-' + (++launchCounter) + '.json');
  const child = spawn(electronPath, [harnessDir, '--firstgroup-profile=' + profile], {
    cwd: repositoryRoot,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      NODE_OPTIONS: [process.env.NODE_OPTIONS, '--import=tsx'].filter(Boolean).join(' '),
      FIRSTGROUP_PROFILE_SMOKE_ROOT: root,
      FIRSTGROUP_PROFILE_SMOKE_STATUS_FILE: statusFile,
      FIRSTGROUP_PROFILE_SMOKE_HOLD_MS: String(holdMs),
    },
  });

  let stdout = '';
  let stderr = '';
  child.stdout.on('data', chunk => {
    stdout += chunk.toString('utf8');
  });
  child.stderr.on('data', chunk => {
    stderr += chunk.toString('utf8');
  });

  const exited = new Promise(resolveExit => {
    if (child.exitCode !== null) {
      resolveExit({ code: child.exitCode, signal: child.signalCode });
    } else {
      child.once('exit', (code, signal) => resolveExit({ code, signal }));
    }
  });

  const ready = (async () => {
    const deadline = Date.now() + 60000;
    let lastStatus;
    while (Date.now() < deadline) {
      lastStatus = await readStatus(statusFile);
      if (
        lastStatus &&
        ['ready', 'lock-rejected', 'ready-timeout', 'failed'].includes(lastStatus.stage)
      ) {
        return lastStatus;
      }
      if (child.exitCode !== null) {
        throw new Error(
          'Electron profile ' +
            profile +
            ' exited before readiness. code=' +
            child.exitCode +
            ' status=' +
            JSON.stringify(lastStatus) +
            ' stdout=' +
            stdout +
            ' stderr=' +
            stderr
        );
      }
      await new Promise(resolveDelay => setTimeout(resolveDelay, 100));
    }
    throw new Error(
      'Timed out waiting for Electron profile ' +
        profile +
        '. pid=' +
        child.pid +
        ' status=' +
        JSON.stringify(lastStatus) +
        ' electron=' +
        electronPath +
        ' harness=' +
        harnessDir +
        ' stdout=' +
        stdout +
        ' stderr=' +
        stderr
    );
  })();

  return { child, ready, exited };
}

async function stopProfile(handle) {
  if (!handle) {
    return;
  }
  if (handle.child.exitCode === null) {
    handle.child.kill();
  }

  let timeout;
  const result = await Promise.race([
    handle.exited,
    new Promise(resolveTimeout => {
      timeout = setTimeout(() => resolveTimeout(undefined), 10000);
    }),
  ]);
  if (timeout) {
    clearTimeout(timeout);
  }
  if (!result) {
    throw new Error('An Electron profile process did not exit after termination was requested.');
  }
}

async function runParent() {
  const electronPath = require('electron');
  const root = await mkdtemp(join(tmpdir(), 'firstgroup-profile-isolation-'));
  const harnessDir = join(root, 'electron-harness');
  let accountA;
  let accountB;
  let duplicateA;

  try {
    await mkdir(harnessDir, { recursive: true });
    await writeFile(
      join(harnessDir, 'package.json'),
      JSON.stringify({
        name: 'signal-desktop',
        productName: 'FirstGroup Signal',
        version: '2.0.0',
        main: 'main.mjs',
      }) + '\n',
      'utf8'
    );
    await writeFile(join(harnessDir, 'main.mjs'), createElectronHarnessSource(), 'utf8');

    accountA = startProfile(electronPath, harnessDir, root, 'phase1-account-a', 120000);
    accountB = startProfile(electronPath, harnessDir, root, 'phase1-account-b', 120000);

    const [readyA, readyB] = await Promise.all([accountA.ready, accountB.ready]);
    assert.equal(readyA.stage, 'ready', 'Profile A must finish Electron startup.');
    assert.equal(readyB.stage, 'ready', 'Profile B must finish Electron startup.');
    assert.equal(readyA.gotLock, true, 'Profile A should acquire its own Electron single-instance lock.');
    assert.equal(readyB.gotLock, true, 'Profile B should acquire its own Electron single-instance lock.');
    assert.notEqual(readyA.pid, readyB.pid, 'The two profiles must run in separate processes.');

    const expectedA = join(root, 'FirstGroup Signal Profiles', 'phase1-account-a');
    const expectedB = join(root, 'FirstGroup Signal Profiles', 'phase1-account-b');
    assert.equal(normalizedPath(readyA.userDataPath), normalizedPath(expectedA));
    assert.equal(normalizedPath(readyB.userDataPath), normalizedPath(expectedB));
    assert.notEqual(normalizedPath(readyA.userDataPath), normalizedPath(readyB.userDataPath));

    duplicateA = startProfile(electronPath, harnessDir, root, 'phase1-account-a', 5000);
    const duplicateReady = await duplicateA.ready;
    assert.equal(duplicateReady.stage, 'lock-rejected', 'A second process for the same profile must be rejected.');
    assert.equal(duplicateReady.gotLock, false, 'The duplicate profile process must not acquire the lock.');
    assert.equal(normalizedPath(duplicateReady.userDataPath), normalizedPath(readyA.userDataPath));

    const duplicateExit = await duplicateA.exited;
    assert.equal(
      duplicateExit.code,
      23,
      'The duplicate profile process should exit with the expected lock-rejection code.'
    );
    assert.equal(accountA.child.exitCode, null, 'The original Profile A process must remain alive.');
    assert.equal(accountB.child.exitCode, null, 'Profile B must remain alive while the duplicate A process is rejected.');

    process.stdout.write(
      JSON.stringify(
        {
          ok: true,
          checks: [
            'two different profiles acquire Electron single-instance locks concurrently',
            'each profile resolves to a different userData directory',
            'a duplicate launch of the same profile is rejected',
            'rejecting a duplicate does not terminate either active profile',
          ],
          profiles: [
            { profile: readyA.profile, userDataPath: readyA.userDataPath, pid: readyA.pid },
            { profile: readyB.profile, userDataPath: readyB.userDataPath, pid: readyB.pid },
          ],
        },
        null,
        2
      ) + '\n'
    );
  } finally {
    const stopped = await Promise.allSettled([
      stopProfile(duplicateA),
      stopProfile(accountA),
      stopProfile(accountB),
    ]);
    await rm(root, { recursive: true, force: true });
    const failedStop = stopped.find(result => result.status === 'rejected');
    if (failedStop && failedStop.status === 'rejected') {
      throw failedStop.reason;
    }
  }
}

await runParent();
