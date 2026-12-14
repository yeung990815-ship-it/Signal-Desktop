// Copyright 2026 Next Stop Ashore contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { app } from 'electron';

import { getEnvironment, isTestEnvironment } from '../ts/environment.std.ts';
import {
  getNextStopAshoreStoragePointerPath,
  resolveNextStopAshoreStorageRoot,
} from '../ts/util/nextStopAshoreStorage.std.ts';

const isAgent = process.argv.includes('--next-stop-ashore-agent');
const isProfile = process.argv.some(argument =>
  argument.startsWith('--next-stop-ashore-profile')
);
const isWorkbench =
  process.argv.includes('--next-stop-ashore-workbench') ||
  (!process.argv.includes('--signal-desktop') &&
    !isAgent &&
    !isTestEnvironment(getEnvironment()));
const isNextStopAshoreProcess = isAgent || isProfile || isWorkbench;

if (isNextStopAshoreProcess && !process.env.SIGNAL_TEST_INFRA_TEST) {
  const defaultAppData = app.getPath('appData');
  process.env.NEXT_STOP_ASHORE_DEFAULT_APPDATA = defaultAppData;

  const pointerPath = getNextStopAshoreStoragePointerPath(defaultAppData);
  if (existsSync(pointerPath)) {
    const pointerText = readFileSync(pointerPath, 'utf8');
    const storageRoot = resolveNextStopAshoreStorageRoot(defaultAppData, pointerText);
    if (storageRoot !== defaultAppData) {
      mkdirSync(storageRoot, { recursive: true });
      app.setPath('appData', storageRoot);
    }
  }
}
