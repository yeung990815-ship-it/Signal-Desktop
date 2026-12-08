// Copyright 2026 FirstGroup contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { assert } from 'chai';

import { getFirstGroupProfile } from '../../util/firstGroupProfile.std.ts';

describe('getFirstGroupProfile', () => {
  it('reads an equals-form profile argument', () => {
    assert.strictEqual(
      getFirstGroupProfile(['signal.exe', '--firstgroup-profile=team_01']),
      'team_01'
    );
  });

  it('reads a separated profile argument', () => {
    assert.strictEqual(
      getFirstGroupProfile(['signal.exe', '--firstgroup-profile', 'Account-2']),
      'account-2'
    );
  });

  it('does not alter the default Signal profile when the argument is absent', () => {
    assert.isUndefined(getFirstGroupProfile(['signal.exe']));
  });

  it('rejects path traversal and invalid profile names', () => {
    assert.throws(
      () => getFirstGroupProfile(['signal.exe', '--firstgroup-profile=../legacy']),
      /Invalid FirstGroup profile/
    );
  });

  it('rejects duplicate profile arguments', () => {
    assert.throws(
      () =>
        getFirstGroupProfile([
          'signal.exe',
          '--firstgroup-profile=one',
          '--firstgroup-profile=two',
        ]),
      /only once/
    );
  });

  it('rejects a missing profile value', () => {
    assert.throws(
      () => getFirstGroupProfile(['signal.exe', '--firstgroup-profile']),
      /Missing value/
    );
  });
});
