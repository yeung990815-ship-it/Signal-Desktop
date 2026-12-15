// Copyright 2026 Next Stop Ashore contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { randomUUID, createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { access, cp, mkdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { cpus } from 'node:os';
import { dirname, join } from 'node:path';
import { app } from 'electron';

const EXPECTED_MODEL_SHA256 =
  '1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b';

type WhisperResult = Readonly<{
  text: string;
  language: string | null;
}>;

async function sha256(filePath: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filePath)) hash.update(chunk);
  return hash.digest('hex');
}

function getBundledWhisperRoot(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'whisper')
    : join(app.getAppPath(), 'build', 'runtime', 'whisper');
}

function getStoredWhisperRoot(): string {
  return join(app.getPath('appData'), 'Next Stop Ashore', 'whisper');
}

async function ensureWhisperRuntime(): Promise<{
  executable: string;
  model: string;
}> {
  const bundledRoot = getBundledWhisperRoot();
  const storedRoot = getStoredWhisperRoot();
  const bundledManifestPath = join(bundledRoot, 'manifest.json');
  const bundledModelPath = join(bundledRoot, 'models', 'ggml-small.bin');
  const bundledExecutablePath = join(bundledRoot, 'bin', 'whisper-cli.exe');

  await Promise.all([
    access(bundledManifestPath),
    access(bundledModelPath),
    access(bundledExecutablePath),
  ]);
  const bundledManifest = JSON.parse(
    await readFile(bundledManifestPath, 'utf8')
  ) as Record<string, unknown>;
  if (
    bundledManifest.engineTag !== 'b5127' ||
    bundledManifest.modelSha256 !== EXPECTED_MODEL_SHA256
  ) {
    throw new Error('The bundled Whisper runtime does not match the approved manifest.');
  }

  const storedModelPath = join(storedRoot, 'models', 'ggml-small.bin');
  const storedExecutablePath = join(storedRoot, 'bin', 'whisper-cli.exe');
  const storedManifestPath = join(storedRoot, 'manifest.json');
  const existingModel = await stat(storedModelPath).catch(() => undefined);
  const existingManifest = await readFile(storedManifestPath, 'utf8').catch(() => '');
  let isReady = false;
  if (existingModel && existingManifest) {
    try {
      const manifest = JSON.parse(existingManifest) as Record<string, unknown>;
      isReady =
        manifest.modelSha256 === EXPECTED_MODEL_SHA256 &&
        existingModel.size > 0 &&
        (await sha256(storedModelPath)) === EXPECTED_MODEL_SHA256;
      if (isReady) await access(storedExecutablePath);
    } catch {
      isReady = false;
    }
  }

  if (!isReady) {
    const stagingRoot = storedRoot + '.installing-' + randomUUID();
    await rm(stagingRoot, { recursive: true, force: true });
    await mkdir(stagingRoot, { recursive: true });
    try {
      await cp(bundledRoot, stagingRoot, { recursive: true });
      const stagedModel = join(stagingRoot, 'models', 'ggml-small.bin');
      if ((await sha256(stagedModel)) !== EXPECTED_MODEL_SHA256) {
        throw new Error('Whisper model copy failed SHA-256 verification.');
      }
      await access(join(stagingRoot, 'bin', 'whisper-cli.exe'));
      await rm(storedRoot, { recursive: true, force: true });
      await rename(stagingRoot, storedRoot);
    } catch (error) {
      await rm(stagingRoot, { recursive: true, force: true });
      throw error;
    }
  }

  return {
    executable: storedExecutablePath,
    model: storedModelPath,
  };
}

function runWhisper(
  executable: string,
  args: ReadonlyArray<string>,
  timeoutMs: number
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, [...args], {
      cwd: dirname(executable),
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    const append = (chunk: Buffer): void => {
      output = (output + chunk.toString('utf8')).slice(-16_000);
    };
    child.stdout.on('data', append);
    child.stderr.on('data', append);
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('Whisper transcription timed out. ' + output));
    }, timeoutMs);
    child.once('error', error => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('exit', code => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error('Whisper transcription failed with exit code ' + code + '. ' + output));
    });
  });
}

export async function transcribeVoiceAudio(audioPath: string): Promise<WhisperResult> {
  const audio = await stat(audioPath);
  if (!audio.isFile() || audio.size <= 44 || audio.size > 24 * 1024 * 1024) {
    throw new Error('Voice message audio is empty or exceeds the 24 MB processing limit.');
  }

  const runtime = await ensureWhisperRuntime();
  const outputBase = join(app.getPath('temp'), 'next-stop-ashore-whisper-' + randomUUID());
  const outputText = outputBase + '.txt';
  const outputJson = outputBase + '.json';
  const threads = Math.max(2, Math.min(6, cpus().length - 1));

  try {
    await runWhisper(
      runtime.executable,
      [
        '-m', runtime.model,
        '-f', audioPath,
        '-l', 'auto',
        '-t', String(threads),
        '-nt',
        '-np',
        '-otxt',
        '-oj',
        '-of', outputBase,
      ],
      15 * 60 * 1000
    );

    const transcript = (await readFile(outputText, 'utf8')).trim();
    if (!transcript) {
      throw new Error('Whisper could not recognize speech in this voice message.');
    }

    let language: string | null = null;
    try {
      const payload = JSON.parse(await readFile(outputJson, 'utf8')) as {
        result?: { language?: unknown };
        language?: unknown;
      };
      const value = payload.result?.language ?? payload.language;
      if (typeof value === 'string') language = value;
    } catch {
      // The text transcript remains usable if the optional JSON sidecar is absent.
    }

    return { text: transcript.slice(0, 5_000), language };
  } finally {
    await Promise.all([
      rm(outputText, { force: true }),
      rm(outputJson, { force: true }),
    ]);
  }
}
