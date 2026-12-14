// Copyright 2026 Next Stop Ashore contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { join } from 'node:path';

const PROFILE_ARGUMENT = '--next-stop-ashore-profile';
const PROFILE_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,39}$/;

export function getNextStopAshoreProfile(
  argv: ReadonlyArray<string>
): string | undefined {
  const values: Array<string> = [];
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === undefined) continue;
    if (argument === PROFILE_ARGUMENT) {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) {
        throw new Error('Missing value for --next-stop-ashore-profile');
      }
      values.push(value);
      index += 1;
    } else if (argument.startsWith(PROFILE_ARGUMENT + '=')) {
      values.push(argument.slice(PROFILE_ARGUMENT.length + 1));
    }
  }
  if (values.length === 0) return undefined;
  if (values.length !== 1) {
    throw new Error('Specify --next-stop-ashore-profile only once');
  }
  const profile = values[0];
  if (profile === undefined || !PROFILE_PATTERN.test(profile)) {
    throw new Error('Invalid Next Stop Ashore profile ID.');
  }
  return profile.toLowerCase();
}

export function getNextStopAshoreProfileUserDataPath(
  appDataPath: string,
  profile: string
): string {
  if (!PROFILE_PATTERN.test(profile) || profile !== profile.toLowerCase()) {
    throw new Error('Invalid Next Stop Ashore profile ID.');
  }
  return join(appDataPath, 'Next Stop Ashore Signal Agents', profile);
}

export function getNextStopAshoreWorkbenchUserDataPath(appDataPath: string): string {
  return join(appDataPath, 'Next Stop Ashore Workbench');
}
