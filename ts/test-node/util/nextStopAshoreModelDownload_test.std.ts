// Copyright 2026 Next Stop Ashore contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { assert } from 'chai';

import { parseContentRangeHeader } from '../../util/nextStopAshoreModelDownload.std.ts';

describe('parseContentRangeHeader', () => {
  it('parses a complete byte range', () => {
    assert.deepEqual(parseContentRangeHeader('bytes 100-199/200'), {
      start: 100,
      end: 199,
      total: 200,
    });
  });

  it('accepts an unknown total length', () => {
    assert.deepEqual(parseContentRangeHeader('bytes 0-9/*'), {
      start: 0,
      end: 9,
    });
  });

  it('trims surrounding whitespace', () => {
    assert.deepEqual(parseContentRangeHeader(' bytes 10-19/100 '), {
      start: 10,
      end: 19,
      total: 100,
    });
  });

  it('rejects an invalid unit or malformed header', () => {
    assert.isUndefined(parseContentRangeHeader('items 0-9/10'));
    assert.isUndefined(parseContentRangeHeader('bytes 0-9'));
  });

  it('rejects a reversed or out-of-bounds range', () => {
    assert.isUndefined(parseContentRangeHeader('bytes 10-9/20'));
    assert.isUndefined(parseContentRangeHeader('bytes 10-20/20'));
  });

  it('rejects unsafe integer values', () => {
    assert.isUndefined(
      parseContentRangeHeader('bytes 0-999999999999999999999/1000000000000000000000')
    );
  });
});
