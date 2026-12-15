// Copyright 2026 Next Stop Ashore contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { contextBridge, ipcRenderer } from 'electron';

const api = {
  listAccounts: () => ipcRenderer.invoke('next-stop-ashore:accounts:list'),
  addAccount: (name: string) =>
    ipcRenderer.invoke('next-stop-ashore:accounts:add', name),
  startLink: (accountId: string) =>
    ipcRenderer.invoke('next-stop-ashore:accounts:start-link', accountId),
  request: (
    accountId: string,
    method: string,
    params?: Record<string, unknown>
  ) =>
    ipcRenderer.invoke(
      'next-stop-ashore:agent:request',
      accountId,
      method,
      params ?? {}
    ),
  removeAccount: (accountId: string) =>
    ipcRenderer.invoke('next-stop-ashore:accounts:remove', accountId),
  restartAccount: (accountId: string) =>
    ipcRenderer.invoke('next-stop-ashore:accounts:restart', accountId),
  translate: (accountId: string, text: string, requestId: string, priority: 'outgoing' | 'incoming' | 'history' = 'incoming') =>
    ipcRenderer.invoke('next-stop-ashore:translate', text, requestId, priority, accountId),
  listTranslations: (accountId: string, conversationId: string) =>
    ipcRenderer.invoke('next-stop-ashore:translations:list', accountId, conversationId),
  saveTranslation: (record: Record<string, unknown>) =>
    ipcRenderer.invoke('next-stop-ashore:translations:save', record),
  translationStatus: () =>
    ipcRenderer.invoke('next-stop-ashore:translation:status'),
  selectStorageDirectory: () =>
    ipcRenderer.invoke('next-stop-ashore:storage:select'),
  transcribeVoice: (
    accountId: string,
    conversationId: string,
    messageId: string,
    attachmentIndex: number,
    sentAt: number | null
  ) =>
    ipcRenderer.invoke(
      'next-stop-ashore:voice:transcribe',
      accountId,
      conversationId,
      messageId,
      attachmentIndex,
      sentAt
    ),
  onEvent: (callback: (event: unknown) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: unknown) =>
      callback(payload);
    ipcRenderer.on('next-stop-ashore:event', listener);
    return () => ipcRenderer.removeListener('next-stop-ashore:event', listener);
  },
};

contextBridge.exposeInMainWorld('nextStopAshore', api);
