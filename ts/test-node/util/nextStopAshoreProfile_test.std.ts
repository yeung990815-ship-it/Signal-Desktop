// Copyright 2026 Next Stop Ashore contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { assert } from 'chai';
import { normalize } from 'node:path';

import {
  getNextStopAshoreProfile,
  getNextStopAshoreProfileUserDataPath,
  getNextStopAshoreWorkbenchUserDataPath,
} from '../../util/nextStopAshoreProfile.std.ts';

describe('getNextStopAshoreProfile', () => {
  it('reads an equals-form profile argument', () => {
    assert.strictEqual(
      getNextStopAshoreProfile(['Signal.exe', '--next-stop-ashore-profile=team_01']),
      'team_01'
    );
  });

  it('reads a separated profile argument and normalises its ID', () => {
    assert.strictEqual(
      getNextStopAshoreProfile(['Signal.exe', '--next-stop-ashore-profile', 'Account-2']),
      'account-2'
    );
  });

  it('leaves the default Signal profile unchanged when no profile is supplied', () => {
    assert.isUndefined(getNextStopAshoreProfile(['Signal.exe']));
  });

  it('rejects path traversal and invalid profile names', () => {
    assert.throws(
      () => getNextStopAshoreProfile(['Signal.exe', '--next-stop-ashore-profile=../legacy']),
      /Invalid Next Stop Ashore profile/
    );
  });

  it('rejects duplicate profile arguments', () => {
    assert.throws(
      () => getNextStopAshoreProfile([
        'Signal.exe',
        '--next-stop-ashore-profile=one',
        '--next-stop-ashore-profile=two',
      ]),
      /only once/
    );
  });

  it('rejects a missing profile value', () => {
    assert.throws(
      () => getNextStopAshoreProfile(['Signal.exe', '--next-stop-ashore-profile']),
      /Missing value/
    );
  });

  it('resolves a unique isolated data directory for each account', () => {
    const appData = 'C:/Users/Employee/AppData/Roaming';
    const first = getNextStopAshoreProfile(['Signal.exe', '--next-stop-ashore-profile=team_a']);
    const second = getNextStopAshoreProfile(['Signal.exe', '--next-stop-ashore-profile=team_b']);
    assert.isString(first);
    assert.isString(second);
    const firstPath = getNextStopAshoreProfileUserDataPath(appData, first as string);
    const secondPath = getNextStopAshoreProfileUserDataPath(appData, second as string);
    assert.notStrictEqual(firstPath, secondPath);
    assert.include(firstPath, 'Next Stop Ashore Signal Agents');
    assert.include(firstPath, 'team_a');
    assert.include(secondPath, 'team_b');
  });

  it('rejects unsafe profile IDs when resolving a data directory', () => {
    for (const profile of ['../outside', 'account/name', 'UPPERCASE', '']) {
      assert.throws(
        () => getNextStopAshoreProfileUserDataPath(
          'C:/Users/Employee/AppData/Roaming',
          profile
        ),
        /Invalid Next Stop Ashore profile ID/
      );
    }
  });
});

describe('getNextStopAshoreWorkbenchUserDataPath', () => {
  it('stores the unified workbench in its own application data directory', () => {
    assert.strictEqual(
      normalize(
        getNextStopAshoreWorkbenchUserDataPath('C:/Users/Employee/AppData/Roaming')
      ),
      normalize('C:/Users/Employee/AppData/Roaming/Next Stop Ashore Workbench')
    );
  });
});
