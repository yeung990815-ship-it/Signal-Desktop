import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';

const RUNTIME = process.env.NEXT_STOP_ASHORE_WHISPER_RUNTIME ||
  path.join(process.cwd(), 'build', 'runtime', 'whisper');
const cli = path.join(RUNTIME, 'bin', 'whisper-cli.exe');
const model = path.join(RUNTIME, 'models', 'ggml-small.bin');
const fixture = path.join(process.cwd(), 'fixtures', 'the_raven.wav');

function makeShortWav(sourcePath, targetPath, seconds = 14) {
  const input = fs.readFileSync(sourcePath);
  if (input.toString('ascii', 0, 4) !== 'RIFF' || input.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('Whisper voice fixture is not a RIFF/WAVE file.');
  }
  let offset = 12;
  let dataOffset = -1;
  let dataHeaderOffset = -1;
  let dataBytes = 0;
  let byteRate = 0;
  let audioFormat = 0;
  let bitsPerSample = 0;
  while (offset + 8 <= input.length) {
    const id = input.toString('ascii', offset, offset + 4);
    const size = input.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === 'fmt ') {
      audioFormat = input.readUInt16LE(body);
      byteRate = input.readUInt32LE(body + 8);
      bitsPerSample = input.readUInt16LE(body + 14);
    } else if (id === 'data') {
      dataHeaderOffset = offset;
      dataOffset = body;
      dataBytes = size;
      break;
    }
    offset = body + size + (size % 2);
  }
  if (dataOffset < 0 || byteRate <= 0 || audioFormat !== 1 || bitsPerSample !== 16) {
    throw new Error('Whisper fixture must contain 16-bit PCM WAV audio.');
  }
  const selectedBytes = Math.min(dataBytes, Math.floor(byteRate * seconds));
  const output = Buffer.concat([
    input.subarray(0, dataOffset),
    input.subarray(dataOffset, dataOffset + selectedBytes),
  ]);
  output.writeUInt32LE(output.length - 8, 4);
  output.writeUInt32LE(selectedBytes, dataHeaderOffset + 4);
  fs.writeFileSync(targetPath, output);
}

function run(executable, args, timeoutMs = 8 * 60 * 1000) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      cwd: path.dirname(executable),
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', chunk => { output = (output + chunk.toString('utf8')).slice(-12000); });
    child.stderr.on('data', chunk => { output = (output + chunk.toString('utf8')).slice(-12000); });
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('Whisper CPU transcription timed out.\n' + output));
    }, timeoutMs);
    child.once('error', error => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('exit', code => {
      clearTimeout(timer);
      if (code !== 0) reject(new Error('whisper-cli exited with code ' + code + '.\n' + output));
      else resolve(output);
    });
  });
}

await Promise.all([fsp.access(cli), fsp.access(model), fsp.access(fixture)]);
const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'next-stop-ashore-whisper-test-'));
const wavPath = path.join(tempDir, 'voice-sample.wav');
const outputBase = path.join(tempDir, 'transcription');
try {
  makeShortWav(fixture, wavPath, 14);
  await run(cli, [
    '-m', model,
    '-f', wavPath,
    '-l', 'auto',
    '-t', String(Math.max(2, Math.min(6, os.cpus().length - 1))),
    '-nt',
    '-np',
    '-otxt',
    '-oj',
    '-of', outputBase,
  ]);
  const textPath = outputBase + '.txt';
  const transcript = (await fsp.readFile(textPath, 'utf8')).trim();
  if (transcript.length < 12 || !/(midnight|dreary|raven|once upon)/i.test(transcript)) {
    throw new Error('Whisper transcription did not match the speech fixture: ' + JSON.stringify(transcript));
  }
  const jsonPath = outputBase + '.json';
  const json = JSON.parse(await fsp.readFile(jsonPath, 'utf8'));
  const language = json?.result?.language ?? json?.language ?? null;
  if (language !== null && language !== 'en') {
    throw new Error('Whisper language detection returned an unexpected language: ' + language);
  }
  console.log(JSON.stringify({
    ok: true,
    engine: 'whisper.cpp b5127',
    model: 'Whisper small multilingual',
    language,
    transcript,
  }));
} finally {
  await fsp.rm(tempDir, { recursive: true, force: true });
}
