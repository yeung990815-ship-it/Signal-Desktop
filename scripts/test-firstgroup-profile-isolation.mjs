import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';

const MARKER = 'FIRSTGROUP_PROFILE_SMOKE:';
const require = createRequire(import.meta.url);
const scriptPath = fileURLToPath(import.meta.url);
const repositoryRoot = resolve(dirname(scriptPath), '..');
const profileModuleUrl = pathToFileURL(
  join(repositoryRoot, 'ts', 'util', 'firstGroupProfile.std.ts')
).href;

function normalizedPath(value) {
  return resolve(value).replaceAll('\\', '/').toLowerCase();
}

function createElectronHarnessSource() {
  return [
    "import { app } from 'electron';",
    "import { mkdirSync } from 'node:fs';",
    "import { getFirstGroupProfile, getFirstGroupProfileUserDataPath } from " +
      JSON.stringify(profileModuleUrl) +
      ';',
    'const marker = ' + JSON.stringify(MARKER) + ';',
    'const profile = getFirstGroupProfile(process.argv);',
    'const appDataRoot = process.env.FIRSTGROUP_PROFILE_SMOKE_ROOT;',
    "if (!profile || !appDataRoot) throw new Error('Missing profile ID or temporary appData root.');",
    "app.setPath('appData', appDataRoot);",
    "const userDataPath = getFirstGroupProfileUserDataPath(app.getPath('appData'), profile);",
    'mkdirSync(userDataPath, { recursive: true });',
    "app.setPath('userData', userDataPath);",
    'const gotLock = app.requestSingleInstanceLock();',
    "const payload = { profile, userDataPath: app.getPath('userData'), gotLock, pid: process.pid };",
    'if (!gotLock) {',
    "  process.stdout.write(marker + JSON.stringify(payload) + '\\n', () => app.exit(23));",
    '} else {',
    '  await app.whenReady();',
    "  process.stdout.write(marker + JSON.stringify(payload) + '\\n');",
    "  const holdMs = Number(process.env.FIRSTGROUP_PROFILE_SMOKE_HOLD_MS || '120000');",
    '  setTimeout(() => app.exit(0), Math.max(5000, Math.min(holdMs, 120000)));',
    '}',
  ].join('\n');
}

function startProfile(electronPath, harnessDir, root, profile, holdMs) {
  const child = spawn(electronPath, [harnessDir, '--firstgroup-profile=' + profile], {
    cwd: repositoryRoot,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      NODE_OPTIONS: [process.env.NODE_OPTIONS, '--import=tsx'].filter(Boolean).join(' '),
      FIRSTGROUP_PROFILE_SMOKE_ROOT: root,
      FIRSTGROUP_PROFILE_SMOKE_HOLD_MS: String(holdMs),
    },
  });

  let stdout = '';
  let stderr = '';
  let readySettled = false;
  let readyResolve;
  let readyReject;
  const ready = new Promise((resolveReady, rejectReady) => {
    readyResolve = resolveReady;
    readyReject = rejectReady;
  });
  const timeout = setTimeout(() => {
    if (!readySettled) {
      readySettled = true;
      readyReject(
        new Error(
          'Timed out waiting for Electron profile ' +
            profile +
            '. stdout=' +
            stdout +
            ' stderr=' +
            stderr
        )
      );
    }
  }, 60000);

  child.stdout.on('data', chunk => {
    stdout += chunk.toString('utf8');
    const markerIndex = stdout.indexOf(MARKER);
    if (markerIndex < 0 || readySettled) {
      return;
    }
    const lineEnd = stdout.indexOf('\n', markerIndex);
    if (lineEnd < 0) {
      return;
    }
    const line = stdout.slice(markerIndex + MARKER.length, lineEnd).trim();
    try {
      const payload = JSON.parse(line);
      readySettled = true;
      clearTimeout(timeout);
      readyResolve(payload);
    } catch (error) {
      readySettled = true;
      clearTimeout(timeout);
      readyReject(error);
    }
  });

  child.stderr.on('data', chunk => {
    stderr += chunk.toString('utf8');
  });

  child.on('error', error => {
    if (!readySettled) {
      readySettled = true;
      clearTimeout(timeout);
      readyReject(error);
    }
  });

  child.on('exit', (code, signal) => {
    if (!readySettled) {
      readySettled = true;
      clearTimeout(timeout);
      readyReject(
        new Error(
          'Electron profile ' +
            profile +
            ' exited before reporting readiness. code=' +
            code +
            ' signal=' +
            signal +
            ' stdout=' +
            stdout +
            ' stderr=' +
            stderr
        )
      );
    }
  });

  const exited = new Promise(resolveExit => {
    if (child.exitCode !== null) {
      resolveExit({ code: child.exitCode, signal: child.signalCode });
    } else {
      child.once('exit', (code, signal) => resolveExit({ code, signal }));
    }
  });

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
        name: 'firstgroup-profile-isolation-smoke',
        version: '1.0.0',
        main: 'main.mjs',
      }) + '\n',
      'utf8'
    );
    await writeFile(join(harnessDir, 'main.mjs'), createElectronHarnessSource(), 'utf8');

    accountA = startProfile(electronPath, harnessDir, root, 'phase1-account-a', 120000);
    accountB = startProfile(electronPath, harnessDir, root, 'phase1-account-b', 120000);

    const [readyA, readyB] = await Promise.all([accountA.ready, accountB.ready]);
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
    assert.equal(duplicateReady.gotLock, false, 'A second process for the same profile must be rejected.');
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
