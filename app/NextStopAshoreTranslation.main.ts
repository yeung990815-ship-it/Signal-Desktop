// Copyright 2026 Next Stop Ashore contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { app, ipcMain } from 'electron';
import type { WebContents } from 'electron';
import { parseContentRangeHeader } from '../ts/util/nextStopAshoreModelDownload.std.ts';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import {
  createReadStream,
  createWriteStream,
  existsSync,
  readFileSync,
} from 'node:fs';
import {
  mkdir,
  open,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { join } from 'node:path';
import { createConnection } from 'node:net';
import { cpus } from 'node:os';

const PORT = 58473;
const MODEL_FILE = 'translategemma-4b-it-Q4_K_M.gguf';
const MODEL_BYTES = 2_489_909_312;
const MODEL_SHA256 =
  '7f7357c14abd9da4eb200b38b05da502cd6e10d7e1d403fbc9f78c19f3209b72';
const MODEL_ALIAS = 'translategemma-4b';
const MODEL_URL =
  'https://huggingface.co/42ailab/TranslateGemma-4B-GGUF/resolve/main/translategemma-4b-it-Q4_K_M.gguf?download=true';

type TranslationProgress = Readonly<{
  requestId: string;
  phase: 'waiting' | 'downloading' | 'verifying' | 'loading' | 'translating';
  percent?: number;
  downloadedBytes?: number;
  totalBytes?: number;
}>;

function notifyProgress(
  sender: WebContents | undefined,
  requestId: string,
  progress: Omit<TranslationProgress, 'requestId'>
): void {
  if (sender && !sender.isDestroyed()) {
    sender.send('next-stop-ashore:translation-progress', { requestId, ...progress });
  }
}

let serverProcess: ChildProcess | undefined;
let serverStartPromise: Promise<void> | undefined;
let serverLogTail = '';
const translationCache = new Map<string, string>();

type TranslationPriority = 'outgoing' | 'incoming' | 'history';
type QueuedTranslation = {
  priority: number;
  sequence: number;
  run: () => Promise<string>;
  resolve: (value: string) => void;
  reject: (error: Error) => void;
};

class TranslationQueue {
  private pending: Array<QueuedTranslation> = [];
  private active = false;
  private sequence = 0;

  enqueue(run: () => Promise<string>, priority: TranslationPriority): Promise<string> {
    if (this.pending.length >= 200) {
      return Promise.reject(new Error('The local translation queue is full. Please wait for active translations to finish.'));
    }
    const rank = priority === 'outgoing' ? 0 : priority === 'incoming' ? 1 : 2;
    return new Promise((resolve, reject) => {
      this.pending.push({ priority: rank, sequence: this.sequence++, run, resolve, reject });
      this.pending.sort((left, right) => left.priority - right.priority || left.sequence - right.sequence);
      void this.drain();
    });
  }

  private async drain(): Promise<void> {
    if (this.active) return;
    this.active = true;
    try {
      while (this.pending.length > 0) {
        const item = this.pending.shift();
        if (!item) continue;
        try {
          item.resolve(await item.run());
        } catch (error) {
          item.reject(error instanceof Error ? error : new Error(String(error)));
        }
      }
    } finally {
      this.active = false;
      if (this.pending.length > 0) void this.drain();
    }
  }
}

const translationQueue = new TranslationQueue();


function runtimeRoot(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'local-ai')
    : join(app.getAppPath(), 'build', 'runtime', 'local-ai');
}

function delay(milliseconds: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, milliseconds));
}

async function isPortOpen(): Promise<boolean> {
  return new Promise(resolve => {
    const socket = createConnection({ host: '127.0.0.1', port: PORT });
    const finish = (result: boolean): void => {
      socket.destroy();
      resolve(result);
    };
    socket.setTimeout(500);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

async function isHealthy(): Promise<boolean> {
  try {
    const response = await fetch(`http://127.0.0.1:${PORT}/health`, {
      signal: AbortSignal.timeout(1_500),
    });
    if (!response.ok) {
      return false;
    }
    const body = await response.text();
    return !/loading/i.test(body);
  } catch {
    return false;
  }
}

async function waitForHealth(timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await isHealthy()) {
      return;
    }
    if (serverProcess?.exitCode !== null && serverProcess?.exitCode !== undefined) {
      throw new Error(
        `Local translation engine exited with code ${serverProcess.exitCode}. ${serverLogTail}`
      );
    }
    await delay(500);
  }
  throw new Error(
    `Local translation engine did not become ready within ${Math.round(timeoutMs / 1000)} seconds. ${serverLogTail}`
  );
}

async function verifyRuntimeFiles(): Promise<{ serverExe: string }> {
  const root = runtimeRoot();
  const serverExe = join(root, 'bin', 'llama-server.exe');
  const manifestPath = join(root, 'manifest.json');

  if (!existsSync(serverExe)) {
    throw new Error('Next Stop Ashore local translation engine is missing from the installation.');
  }
  if (!existsSync(manifestPath)) {
    throw new Error('Local translation runtime manifest is missing.');
  }

  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
    modelSha256?: string;
    modelBytes?: number;
    modelUrl?: string;
    engineBuild?: string;
  };
  if (
    manifest.modelSha256 !== MODEL_SHA256 ||
    manifest.modelBytes !== MODEL_BYTES ||
    manifest.modelUrl !== MODEL_URL ||
    manifest.engineBuild !== 'b13075'
  ) {
    throw new Error('Local translation runtime manifest does not match the approved model and engine.');
  }

  return { serverExe };
}

async function sha256File(filePath: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filePath)) {
    hash.update(chunk);
  }
  return hash.digest('hex');
}

async function isModelReady(modelPath: string): Promise<boolean> {
  try {
    const modelStat = await stat(modelPath);
    if (modelStat.size !== MODEL_BYTES) {
      return false;
    }

    const header = Buffer.alloc(4);
    const handle = await open(modelPath, 'r');
    try {
      await handle.read(header, 0, 4, 0);
    } finally {
      await handle.close();
    }
    if (header.toString('ascii') !== 'GGUF') {
      return false;
    }

    const markerPath = `${modelPath}.verified.json`;
    try {
      const marker = JSON.parse(await readFile(markerPath, 'utf8')) as {
        sha256?: string;
        size?: number;
        mtimeMs?: number;
      };
      if (
        marker.sha256 === MODEL_SHA256 &&
        marker.size === MODEL_BYTES &&
        marker.mtimeMs === modelStat.mtimeMs
      ) {
        return true;
      }
    } catch {
      // A missing or invalid marker means the file must be hashed once.
    }

    const actualHash = await sha256File(modelPath);
    if (actualHash !== MODEL_SHA256) {
      return false;
    }

    const marker = {
      sha256: MODEL_SHA256,
      size: MODEL_BYTES,
      mtimeMs: modelStat.mtimeMs,
    };
    const temporaryMarker = `${markerPath}.tmp`;
    await writeFile(temporaryMarker, JSON.stringify(marker), 'utf8');
    await rename(temporaryMarker, markerPath);
    return true;
  } catch {
    return false;
  }
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

async function ensureModel(
  sender: WebContents | undefined,
  requestId: string
): Promise<string> {
  const modelDirectory = join(
    app.getPath('appData'),
    'Next Stop Ashore',
    'local-ai',
    'models'
  );
  const modelPath = join(modelDirectory, MODEL_FILE);
  const partialPath = `${modelPath}.part`;
  const lockPath = `${modelPath}.lock`;
  const markerPath = `${modelPath}.verified.json`;

  await mkdir(modelDirectory, { recursive: true });
  if (await isModelReady(modelPath)) {
    return modelPath;
  }

  const lockDeadline = Date.now() + 2 * 60 * 60 * 1000;
  let lockHandle: Awaited<ReturnType<typeof open>> | undefined;

  while (!lockHandle) {
    if (await isModelReady(modelPath)) {
      return modelPath;
    }

    try {
      lockHandle = await open(lockPath, 'wx');
      await lockHandle.writeFile(
        JSON.stringify({ pid: process.pid, startedAt: Date.now() }),
        'utf8'
      );
    } catch (error) {
      if (lockHandle) {
        await lockHandle.close().catch(() => undefined);
        lockHandle = undefined;
        await rm(lockPath, { force: true });
      }
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
        throw error;
      }

      try {
        const lock = JSON.parse(await readFile(lockPath, 'utf8')) as {
          pid?: number;
          startedAt?: number;
        };
        const lockStat = await stat(lockPath);
        const stale =
          typeof lock.pid !== 'number'
            ? Date.now() - lockStat.mtimeMs > 2 * 60 * 60 * 1000
            : !isProcessAlive(lock.pid);
        if (stale) {
          await rm(lockPath, { force: true });
          continue;
        }
      } catch {
        // A newly created lock may be visible before its owner finishes writing it.
        // Only remove an unreadable lock after the same stale-lock window.
        const unreadableLockStat = await stat(lockPath).catch(() => undefined);
        if (
          unreadableLockStat &&
          Date.now() - unreadableLockStat.mtimeMs > 2 * 60 * 60 * 1000
        ) {
          await rm(lockPath, { force: true });
          continue;
        }
      }

      if (Date.now() >= lockDeadline) {
        throw new Error('Another Next Stop Ashore account is still preparing the translation model. Please retry shortly.');
      }

      const partialSize = await stat(partialPath)
        .then(result => result.size)
        .catch(() => 0);
      notifyProgress(sender, requestId, {
        phase: 'waiting',
        downloadedBytes: partialSize,
        totalBytes: MODEL_BYTES,
        percent: Math.min(99, Math.floor((partialSize / MODEL_BYTES) * 100)),
      });
      await delay(2_000);
    }
  }

  try {
    if (await isModelReady(modelPath)) {
      return modelPath;
    }

    await rm(modelPath, { force: true });
    await rm(markerPath, { force: true });

    let offset = await stat(partialPath)
      .then(result => result.size)
      .catch(() => 0);
    if (offset > MODEL_BYTES) {
      await rm(partialPath, { force: true });
      offset = 0;
    }

    if (offset === MODEL_BYTES) {
      notifyProgress(sender, requestId, { phase: 'verifying', percent: 99, totalBytes: MODEL_BYTES });
      if (await sha256File(partialPath) === MODEL_SHA256) {
        await rename(partialPath, modelPath);
        const finalStat = await stat(modelPath);
        await writeFile(
          markerPath,
          JSON.stringify({
            sha256: MODEL_SHA256,
            size: MODEL_BYTES,
            mtimeMs: finalStat.mtimeMs,
          }),
          'utf8'
        );
        notifyProgress(sender, requestId, { phase: 'loading', percent: 100 });
        return modelPath;
      }
      await rm(partialPath, { force: true });
      offset = 0;
    }

    const response = await fetch(MODEL_URL, {
      headers: offset > 0 ? { Range: `bytes=${offset}-` } : undefined,
      redirect: 'follow',
      signal: AbortSignal.timeout(2 * 60 * 60 * 1000),
    });

    let append = false;
    if (offset > 0 && response.status === 206) {
      const contentRange = response.headers.get('content-range') || '';
      const parsedContentRange = parseContentRangeHeader(contentRange);
      if (
        !parsedContentRange ||
        parsedContentRange.start !== offset ||
        (parsedContentRange.total !== undefined &&
          parsedContentRange.total !== MODEL_BYTES)
      ) {
        throw new Error('Translation model server returned an invalid resume range. The partial download has been preserved.');
      }
      append = true;
    } else if (response.status === 200) {
      offset = 0;
      append = false;
    } else {
      throw new Error(`TranslateGemma download failed (HTTP ${response.status}). Please retry when the network is stable.`);
    }

    if (!response.body) {
      throw new Error('TranslateGemma download returned an empty response.');
    }

    let receivedBytes = offset;
    let lastProgressPercent = Math.floor((receivedBytes / MODEL_BYTES) * 100);
    notifyProgress(sender, requestId, {
      phase: 'downloading',
      downloadedBytes: receivedBytes,
      totalBytes: MODEL_BYTES,
      percent: Math.floor((receivedBytes / MODEL_BYTES) * 100),
    });

    const progressStream = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        receivedBytes += chunk.length;
        if (receivedBytes > MODEL_BYTES) {
          callback(new Error('TranslateGemma download exceeded the expected model size.'));
          return;
        }
        const percent = Math.floor((receivedBytes / MODEL_BYTES) * 100);
        if (percent !== lastProgressPercent) {
          lastProgressPercent = percent;
          notifyProgress(sender, requestId, {
            phase: 'downloading',
            downloadedBytes: receivedBytes,
            totalBytes: MODEL_BYTES,
            percent,
          });
        }
        callback(null, chunk);
      },
    });

    await pipeline(
      Readable.fromWeb(response.body as import('node:stream/web').ReadableStream),
      progressStream,
      createWriteStream(partialPath, { flags: append ? 'a' : 'w' })
    );

    const partialStat = await stat(partialPath);
    if (partialStat.size !== MODEL_BYTES) {
      throw new Error(
        `TranslateGemma download is incomplete (${partialStat.size} / ${MODEL_BYTES} bytes). Keep the app open and retry; the download can resume.`
      );
    }

    notifyProgress(sender, requestId, { phase: 'verifying', percent: 99, totalBytes: MODEL_BYTES });
    const actualHash = await sha256File(partialPath);
    if (actualHash !== MODEL_SHA256) {
      await rm(partialPath, { force: true });
      throw new Error('TranslateGemma SHA-256 verification failed. The incomplete or modified file was discarded; please retry.');
    }

    await rename(partialPath, modelPath);
    const finalStat = await stat(modelPath);
    await writeFile(
      markerPath,
      JSON.stringify({
        sha256: MODEL_SHA256,
        size: MODEL_BYTES,
        mtimeMs: finalStat.mtimeMs,
      }),
      'utf8'
    );
    notifyProgress(sender, requestId, { phase: 'loading', percent: 100 });
    return modelPath;
  } finally {
    await lockHandle.close().catch(() => undefined);
    await rm(lockPath, { force: true });
  }
}

async function startServer(
  sender: WebContents | undefined,
  requestId: string
): Promise<void> {
  if (await isHealthy()) {
    return;
  }

  const { serverExe } = await verifyRuntimeFiles();
  const modelPath = await ensureModel(sender, requestId);

  // All Signal profiles share one local model and one localhost inference
  // server. Serialize process startup across Electron processes so two
  // accounts opening translation simultaneously cannot race to bind PORT.
  const sharedRuntimeDirectory = join(
    app.getPath('appData'),
    'Next Stop Ashore',
    'local-ai'
  );
  await mkdir(sharedRuntimeDirectory, { recursive: true });
  const startLockPath = join(sharedRuntimeDirectory, 'server-start.lock');
  const lockDeadline = Date.now() + 8 * 60 * 1000;
  let startLock: Awaited<ReturnType<typeof open>> | undefined;

  while (!startLock) {
    if (await isHealthy()) {
      return;
    }

    try {
      startLock = await open(startLockPath, 'wx');
      await startLock.writeFile(
        JSON.stringify({ pid: process.pid, startedAt: Date.now() }),
        'utf8'
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
        throw error;
      }

      try {
        const lock = JSON.parse(await readFile(startLockPath, 'utf8')) as {
          pid?: number;
        };
        const lockStat = await stat(startLockPath);
        if (
          (typeof lock.pid === 'number' && !isProcessAlive(lock.pid)) ||
          Date.now() - lockStat.mtimeMs > 30 * 60 * 1000
        ) {
          await rm(startLockPath, { force: true });
          continue;
        }
      } catch {
        const lockStat = await stat(startLockPath).catch(() => undefined);
        if (lockStat && Date.now() - lockStat.mtimeMs > 30 * 60 * 1000) {
          await rm(startLockPath, { force: true });
          continue;
        }
      }

      if (Date.now() >= lockDeadline) {
        throw new Error('Another Next Stop Ashore account is still starting the local translation engine. Please retry shortly.');
      }
      await delay(500);
    }
  }

  try {
    // A different profile may have completed startup while this profile
    // waited for the cross-process lock.
    if (await isHealthy()) {
      return;
    }
    if (await isPortOpen()) {
      await waitForHealth(8 * 60 * 1000);
      return;
    }

    const threads = Math.max(2, Math.min(6, cpus().length - 1));
    const args = [
      '--model',
      modelPath,
      '--alias',
      MODEL_ALIAS,
      '--host',
      '127.0.0.1',
      '--port',
      String(PORT),
      '--ctx-size',
      '2048',
      '--threads',
      String(threads),
      '--threads-batch',
      String(threads),
      '--n-gpu-layers',
      '0',
      '--parallel',
      '1',
      '--no-jinja',
      '--chat-template',
      'gemma',
      '--no-webui',
    ];

    notifyProgress(sender, requestId, { phase: 'loading' });
    serverLogTail = '';
    // The inference server is shared by every isolated Signal profile. It
    // must outlive whichever profile happened to start it first; otherwise
    // closing that account would terminate translation for every other account.
    // Detach it from this Electron process and let Windows own its lifetime.
    serverProcess = spawn(serverExe, args, {
      cwd: join(runtimeRoot(), 'bin'),
      detached: true,
      windowsHide: true,
      stdio: 'ignore',
    });
    serverProcess.unref();
    serverProcess.once('error', error => {
      serverLogTail = error.message;
    });

    try {
      await waitForHealth(8 * 60 * 1000);
    } catch (error) {
      if (serverProcess && !serverProcess.killed) {
        serverProcess.kill();
      }
      serverProcess = undefined;
      throw error;
    }
  } finally {
    await startLock?.close().catch(() => undefined);
    await rm(startLockPath, { force: true });
  }
}

async function ensureServer(
  sender: WebContents | undefined,
  requestId: string
): Promise<void> {
  if (await isHealthy()) {
    return;
  }
  if (!serverStartPromise) {
    serverStartPromise = startServer(sender, requestId).finally(() => {
      serverStartPromise = undefined;
    });
  }
  await serverStartPromise;
}

function detectSource(text: string): 'zh' | 'en' {
  return /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/u.test(text)
    ? 'zh'
    : 'en';
}

function buildPrompt(text: string, source: 'zh' | 'en' | 'other'): string {
  if (source === 'zh') {
    return [
      'Translate the following Simplified Chinese message into clear, natural English for a fluent Chinese speaker who has lived in the United States for years.',
      'Use common, clear, polite wording. Reduce translationese, but do not imitate slang-heavy native speech, over-localize, exaggerate, or change the sender’s personal voice.',
      'Preserve all information, intent, logic, emotion, tone, politeness, directness, interpersonal distance, and the original Chinese reasoning and structure wherever natural English allows.',
      'Preserve uncertainty and degree exactly, including meanings such as may, should, I feel, a little, seems, and for now. Do not strengthen or weaken claims, conditions, causes, or commitments. Do not add information, omit details, infer an unstated scene, or insert explanations. Use contractions only when they fit the original tone. Do not use em dash or en dash.',
      'Output only one complete English translation. Do not include the original, back-translation, alternatives, notes, or analysis.',
      '',
      'Text to translate:',
      text,
    ].join('\n');
  }

  if (source === 'other') {
    return [
      'Translate the following spoken message from its detected source language into clear, natural Simplified Chinese.',
      'The source may be English or another language. Preserve the speaker’s meaning, tone, politeness, uncertainty, and degree.',
      'Preserve people names, brand names, product names, order IDs, tracking numbers, SKU codes, dates, amounts, and URLs exactly when possible.',
      'Do not summarize, embellish, add information, omit details, or include explanations.',
      'Output only the complete Simplified Chinese translation.',
      '',
      'Speech transcript:',
      text,
    ].join('\n');
  }

  return [
    'Translate the following English message into clear, natural Simplified Chinese.',
    'Preserve all information, intent, logic, emotion, tone, politeness, directness, uncertainty, degree, and interpersonal distance.',
    'Do not summarize, embellish, add information, omit details, or change the original meaning.',
    'Output only one complete Chinese translation, with no explanations or analysis.',
    '',
    'Text to translate:',
    text,
  ].join('\n');
}
async function translateChunk(
  text: string,
  source: 'zh' | 'en' | 'other',
  sender: WebContents | undefined,
  requestId: string
): Promise<string> {
  await ensureServer(sender, requestId);
  notifyProgress(sender, requestId, { phase: 'translating' });
  const response = await fetch(`http://127.0.0.1:${PORT}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model: MODEL_ALIAS,
      messages: [{ role: 'user', content: buildPrompt(text, source) }],
      max_tokens: Math.min(1_000, Math.max(96, text.length * 2)),
      temperature: 0,
      top_p: 0.95,
      top_k: 64,
      stream: false,
    }),
    signal: AbortSignal.timeout(8 * 60 * 1000),
  });

  const body = await response.text();
  if (!response.ok) {
    throw new Error(`Local translation request failed (HTTP ${response.status}): ${body}`);
  }

  const payload = JSON.parse(body) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const translation = String(payload.choices?.[0]?.message?.content || '').trim();
  if (!translation) {
    throw new Error('TranslateGemma returned an empty translation.');
  }

  if (source === 'zh' && /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/u.test(translation)) {
    throw new Error('English translation still contains Chinese characters; refusing to show an invalid result.');
  }
  if (source !== 'zh' && !/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/u.test(translation)) {
    throw new Error('Chinese translation contains no Chinese characters; refusing to show an invalid result.');
  }

  return translation;
}

async function translateText(
  textValue: unknown,
  sender: WebContents | undefined,
  requestId: string,
  accountId: string
): Promise<string> {
  const text = String(textValue || '').trim();
  if (!text) {
    return '';
  }
  if (text.length > 5_000) {
    throw new Error('This message is too long for one local translation request.');
  }

  const source = detectSource(text);
  const key = `${accountId}:${source}: ${text}`;
  const cached = translationCache.get(key);
  if (cached) {
    return cached;
  }

  const result = await translateChunk(text, source, sender, requestId);
  translationCache.set(key, result);
  if (translationCache.size > 2_000) {
    const oldestKey = translationCache.keys().next().value;
    if (oldestKey) {
      translationCache.delete(oldestKey);
    }
  }
  return result;
}

function containsChinese(text: string): boolean {
  return /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/u.test(text);
}

export function translateTextToChinese(
  textValue: unknown,
  sender: WebContents | undefined,
  requestId: string,
  accountId: string
): Promise<string> {
  const text = String(textValue || '').trim();
  if (!text || containsChinese(text)) return Promise.resolve(text);
  if (text.length > 5_000) {
    return Promise.reject(new Error('This voice transcript is too long for one local translation request.'));
  }
  const key = accountId + ':other-to-zh:' + text;
  const cached = translationCache.get(key);
  if (cached) return Promise.resolve(cached);

  return translationQueue.enqueue(async () => {
    const result = await translateChunk(text, 'other', sender, requestId);
    translationCache.set(key, result);
    if (translationCache.size > 2_000) {
      const oldestKey = translationCache.keys().next().value;
      if (oldestKey) translationCache.delete(oldestKey);
    }
    return result;
  }, 'incoming');
}

ipcMain.handle(
  'next-stop-ashore:translate',
  async (event, text: unknown, requestId: unknown, rawPriority: unknown, rawAccountId: unknown) => {
    if (typeof requestId !== 'string' || requestId.length === 0 || requestId.length > 128) {
      throw new Error('Invalid translation request identifier.');
    }
    const accountId = String(rawAccountId ?? '');
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,39}$/.test(accountId)) {
      throw new Error('A valid account scope is required for translation.');
    }
    const priority: TranslationPriority =
      rawPriority === 'outgoing' || rawPriority === 'history'
        ? rawPriority
        : 'incoming';
    return translationQueue.enqueue(
      () => translateText(text, event.sender, requestId, accountId),
      priority
    );
  }
);

// The detached local inference server is shared across profiles and must not
// be killed when an individual Signal profile exits. It is restarted on demand
// after a health check if the process is no longer available.

app.on('before-quit', () => {
  if (serverProcess && !serverProcess.killed) {
    serverProcess.kill();
  }
  serverProcess = undefined;
});

export async function getNextStopAshoreTranslationStatus(): Promise<{
  runtimeAvailable: boolean;
  modelDownloaded: boolean;
  engineRunning: boolean;
  expectedModelBytes: number;
  storageRoot: string;
}> {
  const root = runtimeRoot();
  const serverExe = join(root, 'bin', 'llama-server.exe');
  const manifestPath = join(root, 'manifest.json');
  const modelPath = join(
    app.getPath('appData'),
    'Next Stop Ashore',
    'local-ai',
    'models',
    MODEL_FILE
  );
  const modelSize = await stat(modelPath).then(result => result.size).catch(() => 0);
  return {
    runtimeAvailable: existsSync(serverExe) && existsSync(manifestPath),
    modelDownloaded: modelSize === MODEL_BYTES,
    engineRunning: await isHealthy(),
    expectedModelBytes: MODEL_BYTES,
    storageRoot: app.getPath('appData'),
  };
}
