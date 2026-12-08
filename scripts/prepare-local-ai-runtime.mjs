import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';

const CACHE = process.env.FIRSTGROUP_MODEL_CACHE || path.join(os.tmpdir(), 'firstgroup-translategemma-smoke');
const MODEL_FILE = path.join(CACHE, 'translategemma-4b-it-Q4_K_M.gguf');
const ENGINE_ROOT = path.join(CACHE, 'engine');
const MODEL_SHA256 = '7f7357c14abd9da4eb200b38b05da502cd6e10d7e1d403fbc9f78c19f3209b72';
const MODEL_BYTES = 2489909312;
const ENGINE_SHA256 = 'f4f91398056d28d5259419f683599221972bb3ca5dc062109cccb3e6b003d93b';

async function sha256(file) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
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

const modelStat = await fsp.stat(MODEL_FILE).catch(() => null);
if (!modelStat || modelStat.size !== MODEL_BYTES) {
  throw new Error(`Verified TranslateGemma model is missing or has wrong size: ${MODEL_FILE}`);
}
const actualModelHash = await sha256(MODEL_FILE);
if (actualModelHash !== MODEL_SHA256) throw new Error(`TranslateGemma SHA256 mismatch: ${actualModelHash}`);

const engineZip = path.join(CACHE, 'llama-b13075-win-cpu-x64.zip');
const actualEngineHash = await sha256(engineZip);
if (actualEngineHash !== ENGINE_SHA256) throw new Error(`llama.cpp archive SHA256 mismatch: ${actualEngineHash}`);

const serverExe = findFile(ENGINE_ROOT, 'llama-server.exe');
if (!serverExe) throw new Error('Verified llama.cpp extraction does not contain llama-server.exe');

const projectRoot = process.cwd();
const runtimeRoot = path.join(projectRoot, 'build', 'runtime', 'local-ai');
const binDir = path.join(runtimeRoot, 'bin');
const modelsDir = path.join(runtimeRoot, 'models');
const licensesDir = path.join(runtimeRoot, 'licenses');
await fsp.rm(runtimeRoot, { recursive: true, force: true });
await Promise.all([
  fsp.mkdir(binDir, { recursive: true }),
  fsp.mkdir(modelsDir, { recursive: true }),
  fsp.mkdir(licensesDir, { recursive: true })
]);

const sourceBinDir = path.dirname(serverExe);
for (const entry of await fsp.readdir(sourceBinDir, { withFileTypes: true })) {
  const source = path.join(sourceBinDir, entry.name);
  const destination = path.join(binDir, entry.name);
  if (entry.isFile()) await fsp.copyFile(source, destination);
}
const packagedServer = path.join(binDir, 'llama-server.exe');
if (!(await fsp.stat(packagedServer).catch(() => null))) throw new Error('llama-server.exe was not copied into installer runtime');

const packagedModel = path.join(modelsDir, 'translategemma-4b-it-Q4_K_M.gguf');
await fsp.copyFile(MODEL_FILE, packagedModel);
if (await sha256(packagedModel) !== MODEL_SHA256) throw new Error('Packaged TranslateGemma model failed post-copy SHA256 verification');

const manifest = {
  schema: 1,
  engine: 'llama.cpp',
  engineBuild: 'b13075',
  engineArchiveSha256: ENGINE_SHA256,
  model: '42ailab TranslateGemma 4B Q4_K_M',
  modelFile: path.basename(packagedModel),
  modelBytes: MODEL_BYTES,
  modelSha256: MODEL_SHA256,
  modelLicense: 'Gemma Terms of Use',
  modelLicenseUrl: 'https://ai.google.dev/gemma/terms',
  engineLicense: 'MIT',
  engineLicenseUrl: 'https://github.com/ggml-org/llama.cpp/blob/master/LICENSE',
  inferenceMode: 'plain Gemma chat prompt with --no-jinja --chat-template gemma'
};
await fsp.writeFile(path.join(runtimeRoot, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
await fsp.writeFile(
  path.join(licensesDir, 'THIRD_PARTY_NOTICES.txt'),
  'FirstGroup Signal local translation runtime\n\n' +
    'llama.cpp: MIT License. Source: https://github.com/ggml-org/llama.cpp\n' +
    'TranslateGemma 4B: Google Gemma Terms of Use. Terms: https://ai.google.dev/gemma/terms\n' +
    'GGUF quantization mirror: 42ailab/TranslateGemma-4B-GGUF, based on the upstream Google model.\n',
  'utf8'
);

console.log(JSON.stringify({
  ok: true,
  runtimeRoot,
  engine: packagedServer,
  model: packagedModel,
  modelBytes: MODEL_BYTES,
  modelSha256: MODEL_SHA256
}));
