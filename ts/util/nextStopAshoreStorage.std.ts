// Copyright 2026 Next Stop Ashore contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { isAbsolute, join, resolve } from 'node:path';

export type NextStopAshoreStoragePointer = Readonly<{
  schema: 1;
  root: string;
}>;

export function getNextStopAshoreStoragePointerPath(defaultAppData: string): string {
  return join(defaultAppData, 'Next Stop Ashore', 'storage-location.json');
}

export function resolveNextStopAshoreStorageRoot(
  defaultAppData: string,
  pointerText?: string
): string {
  const fallback = resolve(defaultAppData);
  if (pointerText === undefined || pointerText.trim() === '') {
    return fallback;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(pointerText);
  } catch {
    throw new Error('Next Stop Ashore storage-location file is not valid JSON.');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Next Stop Ashore storage-location file has an invalid shape.');
  }

  const pointer = parsed as Record<string, unknown>;
  if (pointer.schema !== 1 || typeof pointer.root !== 'string' || !pointer.root.trim()) {
    throw new Error('Next Stop Ashore storage-location file has an unsupported schema.');
  }
  if (!isAbsolute(pointer.root)) {
    throw new Error('Next Stop Ashore storage directory must be an absolute path.');
  }

  return resolve(pointer.root);
}
