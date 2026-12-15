// Copyright 2026 Next Stop Ashore contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { randomBytes, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { cp, mkdir, readFile, readdir, rm, stat, writeFile, rename } from 'node:fs/promises';
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { getNextStopAshoreStoragePointerPath } from '../ts/util/nextStopAshoreStorage.std.ts';
import { app, BrowserWindow, dialog, ipcMain, Notification, safeStorage } from 'electron';
import type { IpcMainInvokeEvent } from 'electron';

import { AgentIpcClient } from '../next-stop-ashore/shared/agent-ipc.cjs';
import {
  getNextStopAshoreTranslationStatus,
  translateTextToChinese,
} from './NextStopAshoreTranslation.main.ts';
import { transcribeVoiceAudio } from './NextStopAshoreWhisper.main.ts';

type StoredAccount = Readonly<{
  id: string;
  name: string;
  endpoint: string;
  encryptedToken: string;
  createdAt: number;
}>;

type AgentStatus = Readonly<{
  linked?: boolean;
  ourNumber?: string | null;
  installerStep?: string | null;
  provisioningUrl?: string | null;
  backupStep?: string | null;
  backupProgress?: { currentBytes: number; totalBytes: number } | null;
}>;

type PublicAccount = Readonly<{
  id: string;
  name: string;
  connected: boolean;
  linked: boolean;
  number: string | null;
  installerStep: string | null;
  provisioningUrl: string | null;
  backupStep: string | null;
  backupProgress: { currentBytes: number; totalBytes: number } | null;
  error: string | null;
}>;

type StoredTranslation = Readonly<{
  accountId: string;
  conversationId: string;
  messageId: string | null;
  sentAt: number | null;
  direction: 'incoming' | 'outgoing';
  encryptedOriginal: string;
  encryptedTranslation: string;
  createdAt: number;
}>;

type PublicTranslation = Readonly<{
  messageId: string | null;
  sentAt: number | null;
  direction: 'incoming' | 'outgoing';
  originalText: string;
  translatedText: string;
}>;

type Runtime = {
  child?: ChildProcess;
  client?: AgentIpcClient;
  starting?: Promise<void>;
  error?: string;
  stopping?: boolean;
  reconnectAttempts?: number;
  reconnectTimer?: NodeJS.Timeout;
};

const CONFIG_VERSION = 1;
const ALLOWED_METHODS = new Set([
  'getStatus',
  'getConversations',
  'getMessages',
  'openConversation',
  'sendMessage',
]);

let getWorkbenchWindow: (() => BrowserWindow | undefined) | undefined;
let installed = false;
let shuttingDown = false;
let storedAccounts: Array<StoredAccount> | undefined;
const runtimes = new Map<string, Runtime>();
const notifiedMessages = new Set<string>();

function accountsDirectory(): string {
  return join(app.getPath('userData'), 'next-stop-ashore');
}

function accountsPath(): string {
  return join(accountsDirectory(), 'accounts.json');
}

function translationsPath(): string {
  return join(accountsDirectory(), 'translations.json');
}

async function loadAccounts(): Promise<Array<StoredAccount>> {
  if (storedAccounts) return storedAccounts;
  try {
    const parsed = JSON.parse(await readFile(accountsPath(), 'utf8')) as unknown;
    if (!Array.isArray(parsed)) throw new Error('Account file must contain an array.');
    storedAccounts = parsed.filter((item): item is StoredAccount => {
      if (!item || typeof item !== 'object') return false;
      const value = item as Record<string, unknown>;
      return (
        typeof value.id === 'string' &&
        /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,39}$/.test(value.id) &&
        typeof value.name === 'string' &&
        typeof value.endpoint === 'string' &&
        typeof value.encryptedToken === 'string' &&
        typeof value.createdAt === 'number'
      );
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    storedAccounts = [];
  }
  return storedAccounts;
}

async function saveAccounts(): Promise<void> {
  const path = accountsPath();
  const directory = accountsDirectory();
  await mkdir(directory, { recursive: true });
  const temporary = path + '.' + randomUUID() + '.tmp';
  await writeFile(temporary, JSON.stringify(storedAccounts ?? [], null, 2), {
    encoding: 'utf8',
    mode: 0o600,
    flag: 'wx',
  });
  await rename(temporary, path);
}

function decryptToken(record: StoredAccount): string {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('Windows secure storage is unavailable. Account credentials were not opened.');
  }
  return safeStorage.decryptString(Buffer.from(record.encryptedToken, 'base64'));
}

function createEndpoint(accountId: string): string {
  if (process.platform === 'win32') {
    return '\\\\.\\pipe\\next-stop-ashore-' + accountId + '-' + randomBytes(6).toString('hex');
  }
  return join(app.getPath('temp'), 'next-stop-ashore-' + accountId + '.sock');
}

function delay(milliseconds: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, milliseconds));
}

function scheduleReconnect(record: StoredAccount, runtime: Runtime): void {
  if (shuttingDown || runtime.stopping || runtime.reconnectTimer) return;
  const attempts = runtime.reconnectAttempts ?? 0;
  const waitMs = Math.min(30_000, 1_000 * 2 ** Math.min(attempts, 5));
  runtime.reconnectAttempts = attempts + 1;
  runtime.reconnectTimer = setTimeout(() => {
    runtime.reconnectTimer = undefined;
    void startAgent(record.id).catch(error => {
      runtime.error = error instanceof Error ? error.message : String(error);
      publish('account-reconnect-error', { accountId: record.id, error: runtime.error });
      scheduleReconnect(record, runtime);
    });
  }, waitMs);
}

function publish(name: string, payload: unknown): void {
  const window = getWorkbenchWindow?.();
  if (window && !window.isDestroyed() && !window.webContents.isDestroyed()) {
    window.webContents.send('next-stop-ashore:event', { name, payload });
  }
}

function getRecord(accountId: string): StoredAccount {
  const record = (storedAccounts ?? []).find(item => item.id === accountId);
  if (!record) throw new Error('The selected account does not exist.');
  return record;
}

function makeAgentConfig(record: StoredAccount, token: string): string {
  return JSON.stringify({
    protocolVersion: CONFIG_VERSION,
    accountId: record.id,
    endpoint: record.endpoint,
    token,
  });
}

async function waitForAgent(record: StoredAccount, runtime: Runtime): Promise<void> {
  const token = decryptToken(record);
  let child = runtime.child;

  if (!child || child.exitCode !== null) {
    const configPath = join(
      app.getPath('temp'),
      'next-stop-ashore-agent-' + record.id + '-' + randomUUID() + '.json'
    );
    await writeFile(configPath, makeAgentConfig(record, token), {
      encoding: 'utf8',
      mode: 0o600,
      flag: 'wx',
    });

    const args = [
      ...(app.isPackaged ? [] : [app.getAppPath()]),
      '--next-stop-ashore-agent',
      '--next-stop-ashore-profile',
      record.id,
      '--next-stop-ashore-agent-config',
      configPath,
    ];

    child = spawn(process.execPath, args, {
      cwd: app.getAppPath(),
      detached: true,
      windowsHide: true,
      stdio: 'ignore',
    });
    runtime.child = child;
    child.unref();
    child.once('exit', (code, signal) => {
      runtime.client?.close();
      runtime.client = undefined;
      runtime.child = undefined;
      runtime.error = shuttingDown
        ? undefined
        : 'Signal account process stopped (' + (code ?? signal ?? 'unknown') + ').';
      publish('account-process-exited', { accountId: record.id, error: runtime.error });
      scheduleReconnect(record, runtime);
    });
    child.once('error', error => {
      runtime.error = error.message;
      publish('account-process-error', { accountId: record.id, error: error.message });
    });

    try {
      await connectToAgent(record, runtime, token, child);
    } finally {
      await rm(configPath, { force: true });
    }
    return;
  }

  await connectToAgent(record, runtime, token, child);
}

async function connectToAgent(
  record: StoredAccount,
  runtime: Runtime,
  token: string,
  child: ChildProcess
): Promise<void> {
  let lastError = 'Signal agent did not become ready.';
  for (let attempt = 0; attempt < 90; attempt += 1) {
    if (shuttingDown) throw new Error('Workbench is shutting down.');
    if (child.exitCode !== null) {
      throw new Error('Signal agent exited before connecting (' + child.exitCode + ').');
    }

    const client = new AgentIpcClient({
      endpoint: record.endpoint,
      token,
      accountId: record.id,
      timeoutMs: 1_500,
    });
    try {
      await client.connect();
      runtime.client = client;
      runtime.error = undefined;
      runtime.reconnectAttempts = 0;
      client.on('disconnected', () => {
        if (runtime.client === client) runtime.client = undefined;
        scheduleReconnect(record, runtime);
      });
      client.on('event', (name: string, payload: unknown) => {
        publish(name, { accountId: record.id, payload });
        if (name === 'new-incoming-message') {
          void showIncomingNotification(record, runtime, payload);
        }
      });
      await client.request('ping', {}, 3_000);
      publish('account-connected', { accountId: record.id });
      return;
    } catch (error) {
      client.close();
      lastError = error instanceof Error ? error.message : String(error);
      await delay(500);
    }
  }
  throw new Error(lastError);
}
async function startAgent(accountId: string): Promise<void> {
  const record = getRecord(accountId);
  let runtime = runtimes.get(accountId);
  if (!runtime) {
    runtime = {};
    runtimes.set(accountId, runtime);
  }
  if (runtime.client?.connected) return;
  runtime.stopping = false;
  if (runtime.reconnectTimer) {
    clearTimeout(runtime.reconnectTimer);
    runtime.reconnectTimer = undefined;
  }
  if (runtime.starting) return runtime.starting;

  runtime.starting = waitForAgent(record, runtime)
    .catch(error => {
      runtime!.error = error instanceof Error ? error.message : String(error);
      throw error;
    })
    .finally(() => {
      runtime!.starting = undefined;
    });

  return runtime.starting;
}

async function stopAgent(accountId: string): Promise<void> {
  const runtime = runtimes.get(accountId);
  if (!runtime) return;
  runtime.stopping = true;
  if (runtime.reconnectTimer) {
    clearTimeout(runtime.reconnectTimer);
    runtime.reconnectTimer = undefined;
  }
  const client = runtime.client;
  const child = runtime.child;
  if (client?.connected) {
    await client.request('shutdown', {}, 1_500).catch(() => undefined);
    client.close();
  }
  if (child && child.exitCode === null) {
    await delay(250);
    if (child.exitCode === null) child.kill();
  }
  runtime.client = undefined;
  runtime.child = undefined;
  runtime.starting = undefined;
  runtimes.delete(accountId);
}

async function getPublicAccount(record: StoredAccount): Promise<PublicAccount> {
  const runtime = runtimes.get(record.id);
  let status: AgentStatus = {};
  if (runtime?.client?.connected) {
    try {
      status = (await runtime.client.request('getStatus', {}, 5_000)) as AgentStatus;
    } catch (error) {
      runtime.error = error instanceof Error ? error.message : String(error);
    }
  }
  return {
    id: record.id,
    name: record.name,
    connected: Boolean(runtime?.client?.connected),
    linked: Boolean(status.linked),
    number: status.ourNumber ?? null,
    installerStep: status.installerStep ?? null,
    provisioningUrl: status.provisioningUrl ?? null,
    backupStep: status.backupStep ?? null,
    backupProgress: status.backupProgress ?? null,
    error: runtime?.error ?? null,
  };
}

async function listAccounts(): Promise<Array<PublicAccount>> {
  const records = await loadAccounts();
  return Promise.all(records.map(getPublicAccount));
}

async function loadStoredTranslations(): Promise<Array<StoredTranslation>> {
  try {
    const parsed = JSON.parse(await readFile(translationsPath(), 'utf8')) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is StoredTranslation => {
      if (!item || typeof item !== 'object') return false;
      const value = item as Record<string, unknown>;
      return (
        typeof value.accountId === 'string' &&
        typeof value.conversationId === 'string' &&
        (value.messageId === null || typeof value.messageId === 'string') &&
        (value.sentAt === null || typeof value.sentAt === 'number') &&
        (value.direction === 'incoming' || value.direction === 'outgoing') &&
        typeof value.encryptedOriginal === 'string' &&
        typeof value.encryptedTranslation === 'string' &&
        typeof value.createdAt === 'number'
      );
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

async function saveStoredTranslations(records: Array<StoredTranslation>): Promise<void> {
  const path = translationsPath();
  await mkdir(accountsDirectory(), { recursive: true });
  const temporary = path + '.' + randomUUID() + '.tmp';
  await writeFile(temporary, JSON.stringify(records), {
    encoding: 'utf8',
    mode: 0o600,
    flag: 'wx',
  });
  await rename(temporary, path);
}

async function storeTranslation(
  accountId: string,
  conversationId: string,
  messageId: string | null,
  sentAt: number | null,
  direction: 'incoming' | 'outgoing',
  originalText: string,
  translatedText: string
): Promise<void> {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('Secure local storage is unavailable; translation pair was not persisted.');
  }
  if (!originalText.trim() || !translatedText.trim() || originalText.length > 5_000 || translatedText.length > 10_000) {
    throw new Error('Translation pair is empty or exceeds the supported length.');
  }
  const records = await loadStoredTranslations();
  const key = accountId + ':' + conversationId + ':' + (messageId ?? String(sentAt));
  const filtered = records.filter(item =>
    item.accountId + ':' + item.conversationId + ':' + (item.messageId ?? String(item.sentAt)) !== key
  );
  filtered.push({
    accountId,
    conversationId,
    messageId,
    sentAt,
    direction,
    encryptedOriginal: safeStorage.encryptString(originalText).toString('base64'),
    encryptedTranslation: safeStorage.encryptString(translatedText).toString('base64'),
    createdAt: Date.now(),
  });
  await saveStoredTranslations(filtered.slice(-5_000));
}

async function listTranslations(
  accountId: string,
  conversationId: string
): Promise<Array<PublicTranslation>> {
  const records = await loadStoredTranslations();
  return records
    .filter(item => item.accountId === accountId && item.conversationId === conversationId)
    .slice(-200)
    .map(item => ({
      messageId: item.messageId,
      sentAt: item.sentAt,
      direction: item.direction,
      originalText: safeStorage.decryptString(Buffer.from(item.encryptedOriginal, 'base64')),
      translatedText: safeStorage.decryptString(Buffer.from(item.encryptedTranslation, 'base64')),
    }));
}

async function showIncomingNotification(
  record: StoredAccount,
  runtime: Runtime,
  payload: unknown
): Promise<void> {
  if (!Notification.isSupported() || !runtime.client?.connected) return;
  if (!payload || typeof payload !== 'object') return;
  const value = payload as { conversationId?: unknown; messageId?: unknown };
  const conversationId = String(value.conversationId ?? '');
  const messageId = String(value.messageId ?? '');
  if (!conversationId || !messageId) return;
  const key = record.id + ':' + messageId;
  if (notifiedMessages.has(key)) return;
  notifiedMessages.add(key);
  if (notifiedMessages.size > 5_000) notifiedMessages.clear();
  try {
    const conversations = await runtime.client.request('getConversations', {}, 5_000);
    if (!Array.isArray(conversations)) return;
    const conversation = (conversations as Array<{ id?: string; title?: string }>).find(
      item => item.id === conversationId
    );
    const contactName = conversation?.title?.trim();
    if (!contactName) return;
    new Notification({ title: record.name, body: contactName }).show();
  } catch {
    // Notifications are best-effort and never block message delivery.
  }
}

function assertTrustedSender(event: IpcMainInvokeEvent): void {
  const window = getWorkbenchWindow?.();
  if (!window || window.isDestroyed() || event.sender !== window.webContents) {
    throw new Error('Untrusted workbench IPC sender.');
  }
}

export function installNextStopAshoreWorkbench(
  getWindow: () => BrowserWindow | undefined
): void {
  if (installed) return;
  installed = true;
  getWorkbenchWindow = getWindow;

  ipcMain.handle('next-stop-ashore:accounts:list', async event => {
    assertTrustedSender(event);
    return listAccounts();
  });

  ipcMain.handle('next-stop-ashore:accounts:add', async (event, name: unknown) => {
    assertTrustedSender(event);
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error('Windows secure storage is unavailable; cannot safely store this account.');
    }
    const label = String(name ?? '').trim().slice(0, 48);
    if (!label) throw new Error('Enter an account name first.');

    const records = await loadAccounts();
    const id = 'a-' + randomBytes(9).toString('hex');
    const token = randomBytes(32).toString('hex');
    const record: StoredAccount = {
      id,
      name: label,
      endpoint: createEndpoint(id),
      encryptedToken: safeStorage.encryptString(token).toString('base64'),
      createdAt: Date.now(),
    };
    records.push(record);
    storedAccounts = records;
    await saveAccounts();

    try {
      await startAgent(id);
      const runtime = runtimes.get(id);
      await runtime?.client?.request('startLink', {}, 10_000);
    } catch (error) {
      const runtime = runtimes.get(id);
      if (runtime) runtime.error = error instanceof Error ? error.message : String(error);
    }
    return getPublicAccount(record);
  });

  ipcMain.handle('next-stop-ashore:accounts:start-link', async (event, accountId: unknown) => {
    assertTrustedSender(event);
    const id = String(accountId ?? '');
    await startAgent(id);
    const runtime = runtimes.get(id);
    if (!runtime?.client) throw new Error('Signal account agent is not connected.');
    await runtime.client.request('startLink', {}, 10_000);
    return getPublicAccount(getRecord(id));
  });

  ipcMain.handle(
    'next-stop-ashore:agent:request',
    async (event, accountId: unknown, method: unknown, params: unknown) => {
      assertTrustedSender(event);
      const id = String(accountId ?? '');
      const name = String(method ?? '');
      if (!ALLOWED_METHODS.has(name)) throw new Error('Unsupported account operation.');
      const safeParams =
        params && typeof params === 'object' && !Array.isArray(params)
          ? (params as Record<string, unknown>)
          : {};
      if (name === 'sendMessage') {
        const text = String(safeParams.translatedText ?? '');
        if (!text.trim() || text.length > 10_000) {
          throw new Error('Message text is empty or exceeds the 10,000 character limit.');
        }
      }
      await startAgent(id);
      const runtime = runtimes.get(id);
      if (!runtime?.client) throw new Error('Signal account agent is not connected.');
      const result = await runtime.client.request(name, safeParams);
      if (name === 'sendMessage') {
        const sent = result as { sentAt?: unknown };
        const originalText = String(safeParams.originalText ?? safeParams.translatedText ?? '');
        const translatedText = String(safeParams.translatedText ?? '');
        const conversationId = String(safeParams.conversationId ?? '');
        if (typeof sent?.sentAt === 'number' && conversationId) {
          await storeTranslation(id, conversationId, null, sent.sentAt, 'outgoing', originalText, translatedText);
        }
      }
      return result;
    }
  );

  ipcMain.handle('next-stop-ashore:accounts:remove', async (event, accountId: unknown) => {
    assertTrustedSender(event);
    const id = String(accountId ?? '');
    await stopAgent(id);
    storedAccounts = (await loadAccounts()).filter(record => record.id !== id);
    await saveAccounts();
    return { removed: true, dataPreserved: true };
  });

  ipcMain.handle('next-stop-ashore:accounts:restart', async (event, accountId: unknown) => {
    assertTrustedSender(event);
    const id = String(accountId ?? '');
    await stopAgent(id);
    await startAgent(id);
    return getPublicAccount(getRecord(id));
  });

  ipcMain.handle('next-stop-ashore:translations:list', async (event, accountId: unknown, conversationId: unknown) => {
    assertTrustedSender(event);
    const id = String(accountId ?? '');
    const conversation = String(conversationId ?? '');
    if (!id || !conversation) return [];
    return listTranslations(id, conversation);
  });

  ipcMain.handle('next-stop-ashore:translations:save', async (event, input: unknown) => {
    assertTrustedSender(event);
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new Error('Invalid translation record.');
    }
    const value = input as Record<string, unknown>;
    const accountId = String(value.accountId ?? '');
    const conversationId = String(value.conversationId ?? '');
    const messageId = typeof value.messageId === 'string' ? value.messageId : null;
    const sentAt = typeof value.sentAt === 'number' ? value.sentAt : null;
    const direction = value.direction === 'outgoing' ? 'outgoing' : 'incoming';
    await storeTranslation(
      accountId,
      conversationId,
      messageId,
      sentAt,
      direction,
      String(value.originalText ?? ''),
      String(value.translatedText ?? '')
    );
    return { saved: true };
  });



  ipcMain.handle(
    'next-stop-ashore:voice:transcribe',
    async (
      event,
      rawAccountId: unknown,
      rawConversationId: unknown,
      rawMessageId: unknown,
      rawAttachmentIndex: unknown,
      rawSentAt: unknown
    ) => {
      assertTrustedSender(event);
      const accountId = String(rawAccountId ?? '');
      const conversationId = String(rawConversationId ?? '');
      const messageId = String(rawMessageId ?? '');
      const attachmentIndex = Number(rawAttachmentIndex);
      const sentAt = typeof rawSentAt === 'number' ? rawSentAt : null;
      if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,39}$/.test(accountId)) {
        throw new Error('A valid account is required for voice transcription.');
      }
      if (
        !conversationId ||
        conversationId.length > 256 ||
        !messageId ||
        messageId.length > 256 ||
        !Number.isInteger(attachmentIndex) ||
        attachmentIndex < 0 ||
        attachmentIndex > 20
      ) {
        throw new Error('The selected voice message is invalid.');
      }

      await startAgent(accountId);
      const runtime = runtimes.get(accountId);
      if (!runtime?.client?.connected) {
        throw new Error('The selected Signal account is not connected.');
      }

      const attachmentResult = (await runtime.client.request(
        'getVoiceAttachment',
        { conversationId, messageId, attachmentIndex },
        120_000
      )) as { path?: unknown };
      if (typeof attachmentResult?.path !== 'string') {
        throw new Error('The Signal agent did not return a local voice file.');
      }

      const audioPath = resolve(attachmentResult.path);
      const voiceTempRoot = resolve(
        join(app.getPath('temp'), 'Next Stop Ashore', 'voice', accountId)
      );
      const relativeAudioPath = relative(voiceTempRoot, audioPath);
      if (
        !relativeAudioPath ||
        relativeAudioPath === '..' ||
        relativeAudioPath.startsWith('..' + sep) ||
        isAbsolute(relativeAudioPath)
      ) {
        throw new Error('The voice attachment path failed its local safety check.');
      }

      try {
        const transcription = await transcribeVoiceAudio(audioPath);
        const translatedText = await translateTextToChinese(
          transcription.text,
          event.sender,
          randomUUID(),
          accountId
        );
        await storeTranslation(
          accountId,
          conversationId,
          messageId,
          sentAt,
          'incoming',
          transcription.text,
          translatedText
        );
        return {
          transcript: transcription.text,
          translation: translatedText,
          language: transcription.language,
        };
      } finally {
        await rm(audioPath, { force: true });
      }
    }
  );

  ipcMain.handle('next-stop-ashore:storage:select', async event => {
    assertTrustedSender(event);
    const window = getWorkbenchWindow?.();
    const dialogOptions = {
      title: '选择下一站：上岸的数据存储位置',
      properties: ['openDirectory', 'createDirectory'] as Array<'openDirectory' | 'createDirectory'>,
    };
    const selection = window
      ? await dialog.showOpenDialog(window, dialogOptions)
      : await dialog.showOpenDialog(dialogOptions);
    if (selection.canceled || selection.filePaths.length === 0) {
      return { cancelled: true };
    }

    const targetRoot = resolve(selection.filePaths[0]!);
    const currentRoot = resolve(app.getPath('appData'));
    const defaultRoot = resolve(
      process.env.NEXT_STOP_ASHORE_DEFAULT_APPDATA || app.getPath('appData')
    );
    if (targetRoot === currentRoot) {
      return { changed: false, storageRoot: currentRoot };
    }
    if (parse(targetRoot).root === targetRoot) {
      throw new Error('请选择磁盘内的文件夹，不要直接选择磁盘根目录。');
    }

    const isSameOrChildPath = (parent: string, child: string): boolean => {
      const normalizedParent = resolve(parent);
      const normalizedChild = resolve(child);
      const pathFromParent = relative(normalizedParent, normalizedChild);
      const comparable = process.platform === 'win32'
        ? pathFromParent.toLowerCase()
        : pathFromParent;
      return (
        comparable === '' ||
        (comparable !== '..' &&
          !comparable.startsWith('..' + sep) &&
          !isAbsolute(comparable))
      );
    };
    if (
      isSameOrChildPath(currentRoot, targetRoot) ||
      isSameOrChildPath(targetRoot, currentRoot)
    ) {
      throw new Error('新存储位置不能位于当前数据目录内部，也不能包含当前数据目录。');
    }

    await mkdir(targetRoot, { recursive: true });
    if ((await readdir(targetRoot)).length > 0) {
      throw new Error('请选择一个空文件夹，避免覆盖该位置已有的数据。');
    }

    const folders = [
      'Next Stop Ashore Workbench',
      'Next Stop Ashore Signal Agents',
      join('Next Stop Ashore', 'local-ai'),
      join('Next Stop Ashore', 'whisper'),
    ];
    const stoppedAccountIds = Array.from(runtimes.keys());
    for (const accountId of stoppedAccountIds) {
      await stopAgent(accountId);
    }

    const countDirectory = async (
      root: string
    ): Promise<{ files: number; bytes: number }> => {
      let files = 0;
      let bytes = 0;
      const visit = async (directory: string): Promise<void> => {
        for (const entry of await readdir(directory, { withFileTypes: true })) {
          const path = join(directory, entry.name);
          if (entry.isDirectory()) {
            await visit(path);
          } else if (entry.isFile()) {
            const info = await stat(path);
            files += 1;
            bytes += info.size;
          }
        }
      };
      await visit(root);
      return { files, bytes };
    };

    try {
      for (const folder of folders) {
        const source = join(currentRoot, folder);
        const sourceInfo = await stat(source).catch(() => undefined);
        if (!sourceInfo?.isDirectory()) continue;

        const destination = join(targetRoot, folder);
        await mkdir(dirname(destination), { recursive: true });
        await cp(source, destination, {
          recursive: true,
          force: false,
          errorOnExist: true,
        });
        const [sourceStats, destinationStats] = await Promise.all([
          countDirectory(source),
          countDirectory(destination),
        ]);
        if (
          sourceStats.files !== destinationStats.files ||
          sourceStats.bytes !== destinationStats.bytes
        ) {
          throw new Error('存储迁移校验失败：' + folder);
        }
      }

      const pointerPath = getNextStopAshoreStoragePointerPath(defaultRoot);
      await mkdir(dirname(pointerPath), { recursive: true });
      const temporaryPointer = pointerPath + '.' + randomUUID() + '.tmp';
      await writeFile(
        temporaryPointer,
        JSON.stringify({ schema: 1, root: targetRoot }, null, 2) + '\n',
        { encoding: 'utf8', flag: 'wx' }
      );
      await rename(temporaryPointer, pointerPath);

      setTimeout(() => {
        app.relaunch();
        app.exit(0);
      }, 350);
      return { changed: true, restartScheduled: true, storageRoot: targetRoot };
    } catch (error) {
      for (const folder of folders) {
        await rm(join(targetRoot, folder), { recursive: true, force: true }).catch(() => undefined);
      }
      await startSavedNextStopAshoreAgents().catch(() => undefined);
      throw error;
    }
  });

  ipcMain.handle('next-stop-ashore:translation:status', event => {
    assertTrustedSender(event);
    return getNextStopAshoreTranslationStatus();
  });

  ipcMain.handle('next-stop-ashore:app:version', event => {
    assertTrustedSender(event);
    return app.getVersion();
  });

  app.on('before-quit', () => {
    shuttingDown = true;
    for (const runtime of runtimes.values()) {
      runtime.stopping = true;
      if (runtime.reconnectTimer) clearTimeout(runtime.reconnectTimer);
      runtime.client?.close();
      runtime.child?.kill();
    }
    runtimes.clear();
  });
}

export async function startSavedNextStopAshoreAgents(): Promise<void> {
  const records = await loadAccounts();
  await Promise.all(
    records.map(async record => {
      try {
        await startAgent(record.id);
      } catch (error) {
        const runtime = runtimes.get(record.id);
        if (runtime) runtime.error = error instanceof Error ? error.message : String(error);
        publish('account-start-error', {
          accountId: record.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    })
  );
}

export async function createNextStopAshoreWorkbenchWindow(
  rootDir: string
): Promise<BrowserWindow> {
  const window = new BrowserWindow({
    show: false,
    width: 1500,
    height: 920,
    minWidth: 1120,
    minHeight: 720,
    autoHideMenuBar: true,
    title: '下一站：上岸',
    backgroundColor: '#f5f6f8',
    webPreferences: {
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      sandbox: true,
      contextIsolation: true,
      preload: join(rootDir, 'bundles', 'preload', 'next-stop-ashore.js'),
    },
  });

  window.once('ready-to-show', () => window.show());
  window.on('closed', () => {
    if (!shuttingDown) app.quit();
  });
  await window.loadFile(join(rootDir, 'next-stop-ashore.html'));
  return window;
}
