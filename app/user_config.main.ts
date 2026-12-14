// Copyright 2017 Signal Messenger, LLC
// SPDX-License-Identifier: AGPL-3.0-only

import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { app } from 'electron';

import './next_stop_ashore_storage.main.ts';
import { start } from './base_config.node.ts';
import config from './config.main.ts';
import * as Errors from '../ts/types/errors.std.ts';
import OS from '../ts/util/os/osMain.node.ts';
import { getEnvironment, isTestEnvironment } from '../ts/environment.std.ts';
import {
  getNextStopAshoreProfile,
  getNextStopAshoreProfileUserDataPath,
  getNextStopAshoreWorkbenchUserDataPath,
} from '../ts/util/nextStopAshoreProfile.std.ts';

let userData: string | undefined;
const nextStopAshoreProfile = getNextStopAshoreProfile(process.argv);
const isNextStopAshoreWorkbench =
  process.argv.includes('--next-stop-ashore-workbench') ||
  (!process.argv.includes('--signal-desktop') &&
    !process.argv.includes('--next-stop-ashore-agent') &&
    !isTestEnvironment(getEnvironment()));
// Use separate data directory for benchmarks & development
if (process.env.SIGNAL_TEST_INFRA_TEST) {
  // Signal-Test-Infra-Private uses this
  // oxlint-disable-next-line no-console
  console.info('skipping user data override for test');
} else if (nextStopAshoreProfile !== undefined) {
  userData = getNextStopAshoreProfileUserDataPath(
    app.getPath('appData'),
    nextStopAshoreProfile
  );
} else if (isNextStopAshoreWorkbench) {
  userData = getNextStopAshoreWorkbenchUserDataPath(app.getPath('appData'));
} else if (config.has('storagePath')) {
  userData = String(config.get('storagePath'));
} else if (config.has('storageProfile')) {
  userData = join(
    app.getPath('appData'),
    // oxlint-disable-next-line typescript/restrict-template-expressions
    `Signal-${config.get('storageProfile')}`
  );
} else if (OS.isAppImage()) {
  userData = join(app.getPath('appData'), `${app.getName()} AppImage`);
}

if (userData !== undefined) {
  try {
    mkdirSync(userData, { recursive: true });
  } catch (error) {
    // oxlint-disable-next-line no-console
    console.error('Failed to create userData', Errors.toLogFormat(error));
  }

  app.setPath('userData', userData);
}

// Use console.log because logger isn't fully initialized yet
// oxlint-disable-next-line no-console
console.log(`userData: ${app.getPath('userData')}`);

const userDataPath = app.getPath('userData');
const targetPath = join(userDataPath, 'config.json');

export const userConfig = start({
  name: 'user',
  targetPath,
  throwOnFilesystemErrors: true,
});

export const get = userConfig.get.bind(userConfig);
export const remove = userConfig.remove.bind(userConfig);
export const set = userConfig.set.bind(userConfig);
