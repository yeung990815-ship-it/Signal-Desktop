import fs from 'node:fs';
import path from 'node:path';

const packaged = process.argv.includes('--packaged');
const runtimeRoot = packaged
  ? path.join(process.cwd(), 'release', 'win-unpacked', 'resources', 'local-ai')
  : path.join(process.cwd(), 'build', 'runtime', 'local-ai');

const manifestPath = path.join(runtimeRoot, 'manifest.json');
const serverPath = path.join(runtimeRoot, 'bin', 'llama-server.exe');
const modelPath = path.join(runtimeRoot, 'models', 'translategemma-4b-it-Q4_K_M.gguf');

if (!fs.existsSync(manifestPath)) {
  throw new Error(`Local AI runtime manifest is missing: ${manifestPath}`);
}
if (!fs.existsSync(serverPath)) {
  throw new Error(`llama-server.exe is missing: ${serverPath}`);
}
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
if (
  manifest.engineBuild !== 'b13075' ||
  manifest.modelDelivery !== 'download-on-first-use' ||
  manifest.modelBytes !== 2489909312 ||
  manifest.modelSha256 !== '7f7357c14abd9da4eb200b38b05da502cd6e10d7e1d403fbc9f78c19f3209b72'
) {
  throw new Error('Packaged local AI manifest does not match the approved runtime and model.');
}
if (fs.existsSync(modelPath)) {
  throw new Error('The 2.49GB TranslateGemma model must not be embedded in the Windows installer.');
}

console.log(JSON.stringify({
  ok: true,
  packaged,
  runtimeRoot,
  modelDelivery: manifest.modelDelivery,
  engineBuild: manifest.engineBuild,
  modelSha256: manifest.modelSha256
}));
