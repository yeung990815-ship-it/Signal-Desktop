// Copyright 2026 Next Stop Ashore contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { app, ipcMain } from 'electron';
import type { BrowserWindow, IpcMainEvent } from 'electron';

import { AgentIpcServer } from '../next-stop-ashore/shared/agent-ipc.cjs';
import { getNextStopAshoreProfile } from '../ts/util/nextStopAshoreProfile.std.ts';

export type NextStopAshoreAgentConfigType = Readonly<{
  protocolVersion: 1;
  accountId: string;
  endpoint: string;
  token: string;
}>;

const CONFIG_ARGUMENT = '--next-stop-ashore-agent-config';

export function readNextStopAshoreAgentConfig(
  argv: ReadonlyArray<string>
): NextStopAshoreAgentConfigType | undefined {
  const values: Array<string> = [];
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === CONFIG_ARGUMENT) {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) {
        throw new Error('Missing value for ' + CONFIG_ARGUMENT);
      }
      values.push(value);
      index += 1;
    } else if (argument?.startsWith(CONFIG_ARGUMENT + '=')) {
      values.push(argument.slice(CONFIG_ARGUMENT.length + 1));
    }
  }
  if (values.length === 0) return undefined;
  if (values.length !== 1) {
    throw new Error('Specify ' + CONFIG_ARGUMENT + ' only once');
  }

  const raw = JSON.parse(readFileSync(values[0] as string, 'utf8')) as Record<
    string,
    unknown
  >;
  if (
    raw.protocolVersion !== 1 ||
    typeof raw.accountId !== 'string' ||
    !/^[a-zA-Z0-9_-]{1,40}$/.test(raw.accountId) ||
    typeof raw.endpoint !== 'string' ||
    raw.endpoint.length === 0 ||
    typeof raw.token !== 'string' ||
    raw.token.length < 32
  ) {
    throw new Error('Invalid Next Stop Ashore agent configuration.');
  }
  const profile = getNextStopAshoreProfile(argv);
  if (profile === undefined || profile !== raw.accountId) {
    throw new Error('Agent profile ID must match the configured account ID.');
  }
  return raw as NextStopAshoreAgentConfigType;
}

export async function startNextStopAshoreAgent(
  mainWindow: BrowserWindow,
  config: NextStopAshoreAgentConfigType
): Promise<AgentIpcServer> {
  let server: AgentIpcServer | undefined;
  let rendererReady = false;
  const readyWaiters = new Set<() => void>();
  const pending = new Map<
    string,
    { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }
  >();

  const onRendererReady = (event: IpcMainEvent): void => {
    if (event.sender !== mainWindow.webContents) return;
    rendererReady = true;
    for (const resolve of readyWaiters) resolve();
    readyWaiters.clear();
    server?.sendEvent('renderer-ready', { accountId: config.accountId });
  };

  const onRendererResponse = (
    event: IpcMainEvent,
    response: unknown
  ): void => {
    if (event.sender !== mainWindow.webContents || !response || typeof response !== 'object') {
      return;
    }
    const item = response as {
      id?: unknown;
      ok?: unknown;
      result?: unknown;
      error?: unknown;
    };
    if (typeof item.id !== 'string') return;
    const request = pending.get(item.id);
    if (!request) return;
    pending.delete(item.id);
    clearTimeout(request.timer);
    if (item.ok === true) request.resolve(item.result);
    else request.reject(new Error(typeof item.error === 'string' ? item.error : 'Agent renderer request failed.'));
  };

  const onRendererEvent = (event: IpcMainEvent, value: unknown): void => {
    if (event.sender !== mainWindow.webContents || !value || typeof value !== 'object') {
      return;
    }
    const item = value as { name?: unknown; payload?: unknown };
    if (typeof item.name === 'string') {
      server?.sendEvent(item.name, item.payload);
    }
  };

  const waitForRenderer = (): Promise<void> => {
    if (rendererReady) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const finish = (): void => {
        clearTimeout(timer);
        readyWaiters.delete(finish);
        resolve();
      };
      const timer = setTimeout(() => {
        readyWaiters.delete(finish);
        reject(new Error('Signal renderer did not become ready in time.'));
      }, 45_000);
      readyWaiters.add(finish);
    });
  };

  ipcMain.on('next-stop-ashore:agent-renderer-ready', onRendererReady);
  ipcMain.on('next-stop-ashore:agent-response', onRendererResponse);
  ipcMain.on('next-stop-ashore:agent-event', onRendererEvent);
  mainWindow.webContents.on('did-start-loading', () => {
    rendererReady = false;
  });

  server = new AgentIpcServer({
    endpoint: config.endpoint,
    token: config.token,
    accountId: config.accountId,
    dispatch: async (method, params) => {
      if (method === 'ping') {
        return { accountId: config.accountId, pid: process.pid, rendererReady };
      }
      if (method === 'shutdown') {
        setImmediate(() => app.quit());
        return { accepted: true };
      }
      await waitForRenderer();
      if (pending.size >= 64) {
        throw new Error('Agent is busy; retry after an active request completes.');
      }
      const id = randomUUID();
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error('Renderer request timed out: ' + method));
        }, 45_000);
        pending.set(id, { resolve, reject, timer });
        mainWindow.webContents.send('next-stop-ashore:agent-request', {
          id,
          method,
          params,
        });
      });
    },
  });

  server.on('authenticated', () => {
    server?.sendEvent('agent-connected', {
      accountId: config.accountId,
      pid: process.pid,
    });
  });

  await server.listen();
  if (rendererReady) {
    server.sendEvent('renderer-ready', { accountId: config.accountId });
  }

  app.on('before-quit', () => {
    for (const request of pending.values()) {
      clearTimeout(request.timer);
      request.reject(new Error('Signal agent is shutting down.'));
    }
    pending.clear();
    void server?.close();
    ipcMain.removeListener('next-stop-ashore:agent-renderer-ready', onRendererReady);
    ipcMain.removeListener('next-stop-ashore:agent-response', onRendererResponse);
    ipcMain.removeListener('next-stop-ashore:agent-event', onRendererEvent);
  });

  return server;
}
