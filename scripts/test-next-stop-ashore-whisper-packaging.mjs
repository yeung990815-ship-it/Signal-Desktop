import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const packaged = process.argv.includes('--packaged');
const runtimeRoot = packaged
  ? path.join(process.cwd(), 'release', 'win-unpacked', 'resources', 'whisper')
  : path.join(process.cwd(), 'build', 'runtime', 'whisper');
const manifestPath = path.join(runtimeRoot, 'manifest.json');
const cliPath = path.join(runtimeRoot, 'bin', 'whisper-cli.exe');
const modelPath = path.join(runtimeRoot, 'models', 'ggml-small.bin');
const expectedModelHash = '1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b';
const expectedRuntimeHash = 'f795b2292c7f4dc4caf73ff2cdbd5d7e2d1d3240099fb54a34fa2f7c0b126674';

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}
for (const file of [manifestPath, cliPath, modelPath]) {
  if (!fs.existsSync(file)) throw new Error('Whisper runtime file is missing: ' + file);
}
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
if (
  manifest.engineTag !== 'b5127' ||
  manifest.modelSha256 !== expectedModelHash ||
  manifest.runtimeArchiveSha256 !== expectedRuntimeHash ||
  manifest.transcriptionMode !== 'on-demand local CPU transcription'
) {
  throw new Error('Packaged Whisper manifest does not match the approved runtime and model.');
}
if (sha256(modelPath) !== expectedModelHash) {
  throw new Error('Packaged Whisper model SHA-256 does not match the approved model.');
}
if (!fs.existsSync(path.join(runtimeRoot, 'licenses', 'whisper.cpp-MIT.txt'))) {
  throw new Error('Whisper third-party license notice is missing.');
}
console.log(JSON.stringify({
  ok: true,
  packaged,
  runtimeRoot,
  engine: manifest.engine,
  engineTag: manifest.engineTag,
  model: manifest.model,
  modelBytes: fs.statSync(modelPath).size,
  modelSha256: manifest.modelSha256,
}));
