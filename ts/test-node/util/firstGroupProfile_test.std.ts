// Copyright 2026 FirstGroup contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { assert } from 'chai';

import {
  getFirstGroupProfile,
  getFirstGroupProfileUserDataPath,
} from '../../util/firstGroupProfile.std.ts';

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

  it('resolves distinct isolated data directories for separate profiles', () => {
    const appData = 'C:/Users/Employee/AppData/Roaming';
    const first = getFirstGroupProfile(['signal.exe', '--firstgroup-profile=team_a']);
    const second = getFirstGroupProfile(['signal.exe', '--firstgroup-profile=team_b']);

    if (!first || !second) {
      throw new Error('Expected both profile IDs to be parsed');
    }
    const firstPath = getFirstGroupProfileUserDataPath(appData, first);
    const secondPath = getFirstGroupProfileUserDataPath(appData, second);

    assert.notStrictEqual(firstPath, secondPath);
    assert.include(firstPath, 'FirstGroup Signal Profiles');
    assert.include(firstPath, 'team_a');
    assert.include(secondPath, 'team_b');
  });

  it('keeps the default profile path outside the named profile resolver', () => {
    const profile = getFirstGroupProfile(['signal.exe']);
    assert.isUndefined(profile);
  });

  it('rejects unsafe profile IDs when resolving a data directory', () => {
    for (const profile of ['../outside', 'account/name', 'UPPERCASE', '']) {
      assert.throws(
        () => getFirstGroupProfileUserDataPath('C:/Users/Employee/AppData/Roaming', profile),
        /Invalid FirstGroup profile ID/
      );
    }
  });
});
