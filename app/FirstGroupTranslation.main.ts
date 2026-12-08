// Copyright 2026 FirstGroup contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { app, ipcMain } from 'electron';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { once } from 'node:events';
import { join } from 'node:path';
import net from 'node:net';

const PORT = 58473;
const MODEL_FILE = 'translategemma-4b-it-Q4_K_M.gguf';
const MODEL_BYTES = 2_489_909_312;
const MODEL_SHA256 =
  '7f7357c14abd9da4eb200b38b05da502cd6e10d7e1d403fbc9f78c19f3209b72';
const MODEL_ALIAS = 'firstgroup-translategemma';

let serverProcess: ChildProcess | undefined;
let serverStartPromise: Promise<void> | undefined;
let serverLogTail = '';
const translationCache = new Map<string, string>();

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
    const socket = net.createConnection({ host: '127.0.0.1', port: PORT });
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

async function verifyModelFiles(): Promise<{
  serverExe: string;
  modelPath: string;
}> {
  const root = runtimeRoot();
  const serverExe = join(root, 'bin', 'llama-server.exe');
  const modelPath = join(root, 'models', MODEL_FILE);
  const manifestPath = join(root, 'manifest.json');

  if (!existsSync(serverExe)) {
    throw new Error('FirstGroup local translation engine is missing from the installation.');
  }
  if (!existsSync(modelPath)) {
    throw new Error('TranslateGemma model is missing from the installation.');
  }
  if (!existsSync(manifestPath)) {
    throw new Error('Local translation runtime manifest is missing.');
  }

  const stat = statSync(modelPath);
  if (stat.size !== MODEL_BYTES) {
    throw new Error(
      `TranslateGemma model size check failed: expected ${MODEL_BYTES}, got ${stat.size}.`
    );
  }

  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
    modelSha256?: string;
    engineBuild?: string;
  };
  if (manifest.modelSha256 !== MODEL_SHA256 || manifest.engineBuild !== 'b13075') {
    throw new Error('Local translation runtime manifest does not match the approved model and engine.');
  }

  // The build pipeline verifies the full SHA-256 before packaging. At runtime
  // check the GGUF header so every launch does not re-hash a 2.5 GB model.
  const header = Buffer.alloc(4);
  const handle = await import('node:fs/promises').then(module =>
    module.open(modelPath, 'r')
  );
  try {
    await handle.read(header, 0, 4, 0);
  } finally {
    await handle.close();
  }
  if (header.toString('ascii') !== 'GGUF') {
    throw new Error('TranslateGemma model file is not a valid GGUF model.');
  }

  return { serverExe, modelPath };
}

async function startServer(): Promise<void> {
  if (await isHealthy()) {
    return;
  }

  if (await isPortOpen()) {
    await waitForHealth(8 * 60 * 1000);
    return;
  }

  const { serverExe, modelPath } = await verifyModelFiles();
  const threads = Math.max(2, Math.min(6, (await import('node:os')).cpus().length - 1));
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

  serverLogTail = '';
  serverProcess = spawn(serverExe, args, {
    cwd: join(runtimeRoot(), 'bin'),
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const append = (chunk: Buffer): void => {
    serverLogTail = (serverLogTail + chunk.toString('utf8')).slice(-8_000);
  };
  serverProcess.stdout?.on('data', append);
  serverProcess.stderr?.on('data', append);
  serverProcess.once('error', error => {
    serverLogTail = `${serverLogTail}\n${error.message}`;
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
}

async function ensureServer(): Promise<void> {
  if (await isHealthy()) {
    return;
  }
  if (!serverStartPromise) {
    serverStartPromise = startServer().finally(() => {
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

function buildPrompt(text: string, source: 'zh' | 'en'): string {
  if (source === 'zh') {
    return [
      'Translate the following Simplified Chinese message into natural, clear everyday English.',
      'Write as a fluent Chinese speaker who has lived in the United States for years: natural and polite, but do not over-localize, embellish, add slang, or change the original meaning.',
      'Preserve every fact, name, number, time, condition, uncertainty, emotional tone, politeness level, and interpersonal distance.',
      'Do not add explanations or alternative versions. Do not use em dash or en dash.',
      'Output only the complete English translation.',
      '',
      'Text to translate:',
      text,
    ].join('\n');
  }

  return [
    'Translate the following English message into natural Simplified Chinese.',
    'Preserve every fact, name, number, time, condition, uncertainty, emotional tone, politeness level, and interpersonal distance.',
    'Do not summarize, embellish, add explanations, or change the original meaning.',
    'Output only the complete Chinese translation.',
    '',
    'Text to translate:',
    text,
  ].join('\n');
}

async function translateChunk(text: string, source: 'zh' | 'en'): Promise<string> {
  await ensureServer();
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
  if (source === 'en' && !/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/u.test(translation)) {
    throw new Error('Chinese translation contains no Chinese characters; refusing to show an invalid result.');
  }

  return translation;
}

async function translateText(textValue: unknown): Promise<string> {
  const text = String(textValue || '').trim();
  if (!text) {
    return '';
  }
  if (text.length > 5_000) {
    throw new Error('This message is too long for one local translation request.');
  }

  const source = detectSource(text);
  const key = `${source}: ${text}`;
  const cached = translationCache.get(key);
  if (cached) {
    return cached;
  }

  const result = await translateChunk(text, source);
  translationCache.set(key, result);
  if (translationCache.size > 2_000) {
    const oldestKey = translationCache.keys().next().value;
    if (oldestKey) {
      translationCache.delete(oldestKey);
    }
  }
  return result;
}

ipcMain.handle('firstgroup:translate', async (_event, text: unknown) => {
  return translateText(text);
});

app.on('will-quit', () => {
  if (serverProcess && !serverProcess.killed) {
    serverProcess.kill();
  }
});
