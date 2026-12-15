import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const CACHE = process.env.NEXT_STOP_ASHORE_WHISPER_CACHE ||
  path.join(os.tmpdir(), 'next-stop-ashore-whisper');
const STAGE = process.env.NEXT_STOP_ASHORE_WHISPER_STAGE ||
  path.join(process.cwd(), 'build', 'runtime', 'whisper');

const RUNTIME_URL =
  'https://github.com/ggml-org/whisper.cpp/releases/download/b5127/whisper-bin-x64.zip';
const RUNTIME_SHA256 =
  'f795b2292c7f4dc4caf73ff2cdbd5d7e2d1d3240099fb54a34fa2f7c0b126674';
const MODEL_URL =
  'https://huggingface.co/ggerganov/whisper.cpp/resolve/c521a4b02f422512d734391fdf08bb08c0862f68/ggml-small.bin';
const MODEL_SHA256 =
  '1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b';
const RUNTIME_TAG = 'b5127';

async function sha256(file) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function ensureDownload(url, file, expectedHash) {
  const current = await fsp.stat(file).catch(() => null);
  if (current && current.size > 0 && await sha256(file) === expectedHash) {
    console.log('Verified cached Whisper file:', path.basename(file));
    return;
  }
  await fsp.rm(file, { force: true });
  await fsp.mkdir(path.dirname(file), { recursive: true });
  console.log('Downloading Whisper asset:', url);
  const response = await fetch(url, {
    redirect: 'follow',
    signal: AbortSignal.timeout(45 * 60 * 1000),
  });
  if (!response.ok || !response.body) {
    throw new Error('Whisper asset download failed with HTTP ' + response.status);
  }
  const temporary = file + '.part';
  await fsp.rm(temporary, { force: true });
  await pipeline(Readable.fromWeb(response.body), fs.createWriteStream(temporary));
  const size = (await fsp.stat(temporary)).size;
  if (size <= 0) throw new Error('Whisper asset download returned an empty file.');
  const actualHash = await sha256(temporary);
  if (actualHash !== expectedHash) {
    await fsp.rm(temporary, { force: true });
    throw new Error('Whisper asset SHA-256 mismatch: ' + path.basename(file) + ' (' + actualHash + ')');
  }
  await fsp.rename(temporary, file);
  console.log('Verified Whisper SHA256:', path.basename(file), actualHash, 'bytes:', size);
}

function findFile(root, name) {
  if (!fs.existsSync(root)) return null;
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

await fsp.mkdir(CACHE, { recursive: true });
const runtimeZip = path.join(CACHE, 'whisper-bin-x64.zip');
const modelFile = path.join(CACHE, 'ggml-small.bin');
await ensureDownload(RUNTIME_URL, runtimeZip, RUNTIME_SHA256);
await ensureDownload(MODEL_URL, modelFile, MODEL_SHA256);

const extractDir = path.join(CACHE, 'runtime');
let cli = findFile(extractDir, 'whisper-cli.exe');
if (!cli) {
  await fsp.rm(extractDir, { recursive: true, force: true });
  await fsp.mkdir(extractDir, { recursive: true });
  const result = spawnSync('tar.exe', ['-xf', runtimeZip, '-C', extractDir], {
    encoding: 'utf8',
    windowsHide: true,
  });
  if (result.status !== 0) {
    throw new Error('Could not extract the verified whisper.cpp Windows runtime: ' + (result.stderr || result.stdout));
  }
  cli = findFile(extractDir, 'whisper-cli.exe');
}
if (!cli) {
  throw new Error('Verified whisper.cpp archive does not contain whisper-cli.exe.');
}

await fsp.rm(STAGE, { recursive: true, force: true });
const binDir = path.join(STAGE, 'bin');
const modelsDir = path.join(STAGE, 'models');
const licensesDir = path.join(STAGE, 'licenses');
await Promise.all([
  fsp.mkdir(binDir, { recursive: true }),
  fsp.mkdir(modelsDir, { recursive: true }),
  fsp.mkdir(licensesDir, { recursive: true }),
]);
const sourceBinDir = path.dirname(cli);
for (const entry of await fsp.readdir(sourceBinDir, { withFileTypes: true })) {
  if (!entry.isFile()) continue;
  await fsp.copyFile(
    path.join(sourceBinDir, entry.name),
    path.join(binDir, entry.name)
  );
}
await fsp.copyFile(modelFile, path.join(modelsDir, 'ggml-small.bin'));

const packagedCli = path.join(binDir, 'whisper-cli.exe');
await fsp.access(packagedCli);
const modelStat = await fsp.stat(path.join(modelsDir, 'ggml-small.bin'));
const manifest = {
  schema: 1,
  engine: 'whisper.cpp',
  engineTag: RUNTIME_TAG,
  runtimeArchive: 'whisper-bin-x64.zip',
  runtimeArchiveSha256: RUNTIME_SHA256,
  executable: 'bin/whisper-cli.exe',
  model: 'OpenAI Whisper small multilingual',
  modelFile: 'models/ggml-small.bin',
  modelUrl: MODEL_URL,
  modelBytes: modelStat.size,
  modelSha256: MODEL_SHA256,
  modelLicense: 'MIT',
  modelLicenseUrl: 'https://github.com/openai/whisper/blob/main/LICENSE',
  engineLicense: 'MIT',
  engineLicenseUrl: 'https://github.com/ggml-org/whisper.cpp/blob/b5127/LICENSE',
  transcriptionMode: 'on-demand local CPU transcription',
};
await fsp.writeFile(path.join(STAGE, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');

const license = [
  'MIT License',
  '',
  'Copyright (c) 2023-2026 The ggml authors',
  '',
  'Permission is hereby granted, free of charge, to any person obtaining a copy',
  'of this software and associated documentation files (the "Software"), to deal',
  'in the Software without restriction, including without limitation the rights',
  'to use, copy, modify, merge, publish, distribute, sublicense, and/or sell',
  'copies of the Software, and to permit persons to whom the Software is',
  'furnished to do so, subject to the following conditions:',
  '',
  'The above copyright notice and this permission notice shall be included in all',
  'copies or substantial portions of the Software.',
  '',
  'THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR',
  'IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,',
  'FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE',
  'AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER',
  'LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,',
  'OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE',
  'SOFTWARE.',
  '',
].join('\n');
await fsp.writeFile(path.join(licensesDir, 'whisper.cpp-MIT.txt'), license, 'utf8');
await fsp.writeFile(
  path.join(licensesDir, 'THIRD_PARTY_NOTICES.txt'),
  'Next Stop Ashore voice transcription runtime\n\n' +
    'whisper.cpp: MIT License. Source: https://github.com/ggml-org/whisper.cpp\n' +
    'Whisper small multilingual model: MIT License. Source: https://github.com/openai/whisper\n',
  'utf8'
);

console.log(JSON.stringify({
  ok: true,
  stage: STAGE,
  executable: packagedCli,
  modelBytes: modelStat.size,
  modelSha256: MODEL_SHA256,
  runtimeArchiveSha256: RUNTIME_SHA256,
}));
