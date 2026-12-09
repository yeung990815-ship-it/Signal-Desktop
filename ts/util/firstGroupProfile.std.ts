// Copyright 2026 FirstGroup contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { join } from 'node:path';

const PROFILE_ARGUMENT = '--firstgroup-profile';
const PROFILE_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,39}$/;

/**
 * Read a FirstGroup isolated Signal profile from process arguments.
 *
 * Each profile is launched as a separate Signal Desktop process and receives
 * its own Electron userData directory. Signal's own single-instance lock,
 * protocol database, attachments, and cryptographic state therefore remain
 * scoped to that profile rather than being shared between accounts.
 */
export function getFirstGroupProfile(
  argv: ReadonlyArray<string>
): string | undefined {
  const values: Array<string> = [];

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === undefined) {
      continue;
    }

    if (argument === PROFILE_ARGUMENT) {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) {
        throw new Error('Missing value for --firstgroup-profile');
      }
      values.push(value);
      index += 1;
    } else if (argument.startsWith(`${PROFILE_ARGUMENT}=`)) {
      values.push(argument.slice(PROFILE_ARGUMENT.length + 1));
    }
  }

  if (values.length === 0) {
    return undefined;
  }
  if (values.length !== 1) {
    throw new Error('Specify --firstgroup-profile only once');
  }

  const profile = values[0];
  if (profile === undefined || !PROFILE_PATTERN.test(profile)) {
    throw new Error(
      'Invalid FirstGroup profile. Use 1-40 letters, numbers, underscores or hyphens; the first character must be a letter or number.'
    );
  }

  return profile.toLowerCase();
}

/**
 * Resolve the isolated userData directory for a validated FirstGroup profile.
 * The caller must pass the result of getFirstGroupProfile, never raw input.
 */
export function getFirstGroupProfileUserDataPath(
  appDataPath: string,
  profile: string
): string {
  if (!PROFILE_PATTERN.test(profile) || profile !== profile.toLowerCase()) {
    throw new Error('Invalid FirstGroup profile ID');
  }

  return join(appDataPath, 'FirstGroup Signal Profiles', profile);
}
