// Copyright 2026 Next Stop Ashore contributors
// SPDX-License-Identifier: AGPL-3.0-only

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

// Exercise the actual message projection without loading Electron or real accounts.
const source = readFileSync(
  new URL('../ts/nextStopAshoreAgentBridge.preload.ts', import.meta.url),
  'utf8'
);
const match = source.match(
  /^function serialiseMessage\([\s\S]*?(?=^async function getMessages\()/m
);
assert.ok(match, 'Could not locate the actual attachment projection');
const project = runInNewContext(
  stripTypeScriptTypes(match[0]) + '\nserialiseMessage;',
  {
    isVoiceMessage: attachment => attachment.syntheticVoice === true,
    // Simulate the prohibited legacy helper returning sensitive information.
    getLocalAttachmentUrl: () => 'SYNTHETIC_KEY_BEARING_URL',
  }
);

for (const version of [1, 2]) {
  const attachment = {
    version,
    contentType: 'audio/ogg',
    fileName: 'test.ogg',
    size: 123,
    syntheticVoice: true,
    path: 'SYNTHETIC_PRIVATE_PATH',
    localKey: 'SYNTHETIC_LOCAL_KEY',
    key: 'SYNTHETIC_REMOTE_KEY',
    downloadPath: 'SYNTHETIC_DOWNLOAD_PATH',
    attachmentUrl: 'SYNTHETIC_UNTRUSTED_URL',
    digest: 'SYNTHETIC_DIGEST',
    incrementalMac: 'SYNTHETIC_MAC',
  };
  const result = project({
    id: 'test-message',
    body: 'Synthetic message',
    attachments: [attachment],
  });
  assert.equal(result.attachments.length, 1);
  const output = result.attachments[0];
  assert.equal(output.attachmentUrl, null);
  assert.equal(output.fileName, 'test.ogg');
  assert.equal(output.isVoiceMessage, true);
  assert.deepEqual(
    Object.keys(output).sort(),
    [
      'attachmentUrl', 'caption', 'contentType', 'duration', 'fileName',
      'height', 'isVoiceMessage', 'size', 'width',
    ].sort()
  );
  assert.doesNotMatch(JSON.stringify(result), /SYNTHETIC_/);
}

console.log('Attachment privacy regression: both synthetic versions passed.');
