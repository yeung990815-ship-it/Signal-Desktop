import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const ENGINE_URL = 'https://github.com/ggml-org/llama.cpp/releases/download/b13075/llama-b13075-bin-win-cpu-x64.zip';
const ENGINE_SHA256 = 'f4f91398056d28d5259419f683599221972bb3ca5dc062109cccb3e6b003d93b';
const MODEL_URL = 'https://huggingface.co/42ailab/TranslateGemma-4B-GGUF/resolve/main/translategemma-4b-it-Q4_K_M.gguf?download=true';
const MODEL_SHA256 = '7f7357c14abd9da4eb200b38b05da502cd6e10d7e1d403fbc9f78c19f3209b72';
const MODEL_BYTES = 2489909312;
const CACHE = process.env.FIRSTGROUP_MODEL_CACHE || path.join(os.tmpdir(), 'firstgroup-translategemma-smoke');
const STAGED_RUNTIME = process.env.FIRSTGROUP_RUNTIME_ROOT;
const ENGINE_ZIP = path.join(CACHE, 'llama-b13075-win-cpu-x64.zip');
const MODEL_FILE = STAGED_RUNTIME
  ? path.join(STAGED_RUNTIME, 'models', 'translategemma-4b-it-Q4_K_M.gguf')
  : path.join(CACHE, 'translategemma-4b-it-Q4_K_M.gguf');

async function sha256(file) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function ensureDownload(url, file, expectedHash, expectedBytes = 0) {
  try {
    const stat = await fsp.stat(file);
    if ((!expectedBytes || stat.size === expectedBytes) && await sha256(file) === expectedHash) {
      console.log('Verified cached file:', path.basename(file));
      return;
    }
    await fsp.rm(file, { force: true });
  } catch {}
  console.log('Downloading:', url);
  const response = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(30 * 60 * 1000) });
  if (!response.ok || !response.body) throw new Error(`Download failed HTTP ${response.status}: ${url}`);
  await pipeline(Readable.fromWeb(response.body), fs.createWriteStream(file));
  const stat = await fsp.stat(file);
  if (expectedBytes && stat.size !== expectedBytes) throw new Error(`File size mismatch for ${file}: ${stat.size} != ${expectedBytes}`);
  const actual = await sha256(file);
  if (actual !== expectedHash) throw new Error(`SHA256 mismatch for ${file}: ${actual} != ${expectedHash}`);
  console.log('Verified SHA256:', path.basename(file), actual);
}

async function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(error => error ? reject(error) : resolve(address.port));
    });
  });
}

function findFile(root, name) {
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const target = path.join(root, entry.name);
    if (entry.isFile() && entry.name.toLowerCase() === name.toLowerCase()) return target;
    if (entry.isDirectory()) {
      const found = findFile(target, name);
      if (found) return found;
    }
  }
  return null;
}

async function translate(port, text, instruction) {
  const response = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model: 'firstgroup-translategemma',
      messages: [{
        role: 'user',
        content: `${instruction}\n\nText:\n${text}`
      }],
      max_tokens: 96,
      temperature: 0,
      top_p: 0.95,
      top_k: 64,
      stream: false
    }),
    signal: AbortSignal.timeout(180000)
  });
  const body = await response.text();
  if (!response.ok) throw new Error(`Translation HTTP ${response.status}: ${body}`);
  const payload = JSON.parse(body);
  return String(payload?.choices?.[0]?.message?.content || '').trim();
}

await fsp.mkdir(CACHE, { recursive: true });
let serverExe;
if (STAGED_RUNTIME) {
  const modelStat = await fsp.stat(MODEL_FILE);
  if (modelStat.size !== MODEL_BYTES || await sha256(MODEL_FILE) !== MODEL_SHA256) {
    throw new Error('Packaged TranslateGemma model failed size or SHA256 verification.');
  }
  serverExe = path.join(STAGED_RUNTIME, 'bin', 'llama-server.exe');
  await fsp.access(serverExe);
  console.log('Testing the staged installer runtime:', STAGED_RUNTIME);
} else {
  await ensureDownload(ENGINE_URL, ENGINE_ZIP, ENGINE_SHA256);
  await ensureDownload(MODEL_URL, MODEL_FILE, MODEL_SHA256, MODEL_BYTES);

  const listing = spawnSync('tar.exe', ['-tf', ENGINE_ZIP], { encoding: 'utf8', windowsHide: true });
  if (listing.status !== 0) throw new Error(`Could not inspect llama.cpp archive: ${listing.stderr || listing.stdout}`);
  const serverEntries = listing.stdout.split(/\r?\n/).filter(line => /llama-server\.exe$/i.test(line));
  console.log('llama-server archive entries:', serverEntries);
  if (serverEntries.length === 0) throw new Error('Verified llama.cpp archive does not contain llama-server.exe');

  const extractDir = path.join(CACHE, 'engine');
  await fsp.rm(extractDir, { recursive: true, force: true });
  await fsp.mkdir(extractDir, { recursive: true });
  const extract = spawnSync('tar.exe', ['-xf', ENGINE_ZIP, '-C', extractDir], { encoding: 'utf8', windowsHide: true });
  if (extract.status !== 0) throw new Error(`Could not extract llama.cpp runtime: ${extract.stderr || extract.stdout}`);
  serverExe = findFile(extractDir, 'llama-server.exe');
  if (!serverExe) {
    console.log('Extracted top-level entries:', fs.readdirSync(extractDir));
    throw new Error('llama-server.exe missing after extracting the verified Windows runtime archive');
  }
}

const port = await freePort();
const args = [
  '--model', MODEL_FILE,
  '--alias', 'firstgroup-translategemma',
  '--host', '127.0.0.1',
  '--port', String(port),
  '--ctx-size', '2048',
  '--threads', String(Math.max(2, Math.min(6, os.cpus().length - 1))),
  '--threads-batch', String(Math.max(2, Math.min(6, os.cpus().length - 1))),
  '--n-gpu-layers', '0',
  '--parallel', '1',
  '--no-jinja',
  '--chat-template', 'gemma',
  '--no-webui'
];
const child = spawn(serverExe, args, { cwd: path.dirname(serverExe), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
let tail = '';
const append = chunk => { tail = (tail + chunk.toString('utf8')).slice(-16000); };
child.stdout.on('data', append);
child.stderr.on('data', append);
let spawnError;
child.once('error', error => { spawnError = error; append(error.stack || error.message); });

try {
  const deadline = Date.now() + 8 * 60 * 1000;
  let healthy = false;
  while (Date.now() < deadline) {
    if (spawnError) throw spawnError;
    if (child.exitCode !== null) throw new Error(`llama-server exited during model load: ${child.exitCode}\n${tail}`);
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1500) });
      if (response.ok && !/loading/i.test(await response.text())) { healthy = true; break; }
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  if (!healthy) throw new Error(`TranslateGemma did not become healthy within 8 minutes.\n${tail}`);

  const chinese = await translate(port, 'Hello.', 'Translate the following English text into Simplified Chinese. Output only the translation.');
  if (!/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/u.test(chinese) || !/(你好|您好|嗨)/u.test(chinese)) {
    throw new Error(`English-to-Chinese translation smoke test failed: ${JSON.stringify(chinese)}\n${tail}`);
  }

  const english = await translate(port, '你好。', 'Translate the following Simplified Chinese text into English. Output only the translation.');
  if (!/\b(hello|hi)\b/i.test(english)) {
    throw new Error(`Chinese-to-English translation smoke test failed: ${JSON.stringify(english)}\n${tail}`);
  }

  console.log(JSON.stringify({
    ok: true,
    engine: 'llama.cpp b13075',
    model: '42ailab TranslateGemma 4B Q4_K_M',
    englishToChinese: chinese,
    chineseToEnglish: english
  }));
} finally {
  try { child.kill(); } catch {}
  await Promise.race([
    new Promise(resolve => child.once('exit', resolve)),
    new Promise(resolve => setTimeout(resolve, 5000))
  ]);
}
