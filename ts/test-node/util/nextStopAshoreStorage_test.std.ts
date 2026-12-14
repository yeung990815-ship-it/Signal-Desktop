// Copyright 2026 Next Stop Ashore contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { assert } from 'chai';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

import {
  getNextStopAshoreStoragePointerPath,
  resolveNextStopAshoreStorageRoot,
} from '../../util/nextStopAshoreStorage.std.ts';

describe('Next Stop Ashore storage location', () => {
  const defaultRoot = join(tmpdir(), 'next-stop-ashore-default');
  const customRoot = join(tmpdir(), 'next-stop-ashore-custom');

  it('uses the default app data directory when no pointer exists', () => {
    assert.strictEqual(resolveNextStopAshoreStorageRoot(defaultRoot), resolve(defaultRoot));
  });

  it('resolves a selected absolute storage directory', () => {
    assert.strictEqual(
      resolveNextStopAshoreStorageRoot(
        defaultRoot,
        JSON.stringify({ schema: 1, root: customRoot })
      ),
      resolve(customRoot)
    );
  });

  it('stores the pointer outside the relocatable data directory', () => {
    assert.strictEqual(
      getNextStopAshoreStoragePointerPath(defaultRoot),
      join(defaultRoot, 'Next Stop Ashore', 'storage-location.json')
    );
  });

  it('rejects malformed pointer JSON', () => {
    assert.throws(
      () => resolveNextStopAshoreStorageRoot(defaultRoot, '{'),
      /not valid JSON/
    );
  });

  it('rejects unsupported pointer schemas and relative paths', () => {
    assert.throws(
      () => resolveNextStopAshoreStorageRoot(
        defaultRoot,
        JSON.stringify({ schema: 2, root: customRoot })
      ),
      /unsupported schema/
    );
    assert.throws(
      () => resolveNextStopAshoreStorageRoot(
        defaultRoot,
        JSON.stringify({ schema: 1, root: 'relative-folder' })
      ),
      /absolute path/
    );
  });
});
