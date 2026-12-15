// Copyright 2026 Next Stop Ashore contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { ipcRenderer } from 'electron';
import { NavTab } from './types/Nav.std.ts';
import { getLocalAttachmentUrl } from './util/getLocalAttachmentUrl.std.ts';

type AgentRequest = Readonly<{
  id: string;
  method: string;
  params?: Record<string, unknown>;
}>;

let isAgentMode = false;
let reduxReady = false;
let attached = false;

void ipcRenderer
  .invoke('next-stop-ashore:agent-mode')
  .then((enabled: unknown) => {
    isAgentMode = enabled === true;
    if (isAgentMode && reduxReady) attachAgentBridge();
  })
  .catch(() => {
    isAgentMode = false;
  });

window.addEventListener('next-stop-ashore:redux-ready', () => {
  reduxReady = true;
  if (isAgentMode) attachAgentBridge();
});

function getStatus(): Record<string, unknown> {
  const state = window.reduxStore.getState();
  const user = state.user;
  const installer = state.installer as unknown as Record<string, unknown> | undefined;
  const provisioningUrl = installer?.provisioningUrl as
    | { value?: unknown; loadingState?: unknown }
    | undefined;
  const currentBytes = installer?.currentBytes;
  const totalBytes = installer?.totalBytes;
  return {
    linked: Boolean(user?.ourAci && user?.ourNumber),
    ourAci: user?.ourAci ?? null,
    ourNumber: user?.ourNumber ?? null,
    ourPni: user?.ourPni ?? null,
    appView: state.app?.appView ?? null,
    installerStep: installer?.step ?? null,
    provisioningUrl:
      typeof provisioningUrl?.value === 'string'
        ? provisioningUrl.value
        : null,
    provisioningUrlState: provisioningUrl?.loadingState ?? null,
    backupStep: installer?.backupStep ?? null,
    backupProgress:
      typeof currentBytes === 'number' && typeof totalBytes === 'number'
        ? { currentBytes, totalBytes }
        : null,
  };
}

function getConversations(): Array<Record<string, unknown>> {
  const state = window.reduxStore.getState();
  const lookup = state.conversations?.conversationLookup ?? {};
  return Object.values(lookup)
    .filter(conversation => !conversation.isMe)
    .map(conversation => ({
      id: conversation.id,
      title: conversation.title ?? conversation.name ?? conversation.profileName ?? conversation.e164 ?? 'Unknown',
      type: conversation.type,
      e164: conversation.e164 ?? null,
      serviceId: conversation.serviceId ?? null,
      isArchived: Boolean(conversation.isArchived),
      isBlocked: Boolean(conversation.isBlocked),
      unreadCount: conversation.unreadCount ?? 0,
      lastMessage: conversation.lastMessage
        ? {
            text: conversation.lastMessage.deletedForEveryone
              ? null
              : conversation.lastMessage.text ?? null,
            timestamp: conversation.timestamp ?? conversation.lastMessageReceivedAt ?? null,
            status: conversation.lastMessage.deletedForEveryone
              ? null
              : conversation.lastMessage.status ?? null,
          }
        : null,
    }));
}

async function openConversation(conversationId: string): Promise<void> {
  await window.reduxActions.nav.changeLocation({
    tab: NavTab.Chats,
    details: { conversationId },
  });
}

function serialiseMessage(message: Record<string, unknown>): Record<string, unknown> {
  const rawAttachments = message.attachments as
    | ReadonlyArray<Record<string, unknown>>
    | undefined;
  const attachments = Array.isArray(rawAttachments)
    ? rawAttachments.map((attachment, index) => ({
        index,
        contentType: attachment.contentType ?? null,
        fileName: attachment.fileName ?? null,
        size: attachment.size ?? null,
        flags: attachment.flags ?? null,
        duration: attachment.duration ?? null,
        isVoiceMessage: Boolean(attachment.isVoiceMessage),
      }))
    : [];
  return {
    id: message.id ?? null,
    conversationId: message.conversationId ?? null,
    body: message.body ?? null,
    type: message.type ?? null,
    sentAt: message.sent_at ?? null,
    receivedAt: message.received_at ?? null,
    isErased: Boolean(message.isErased),
    attachments,
  };
}

async function getMessages(params: Record<string, unknown>): Promise<Array<Record<string, unknown>>> {
  const conversationId = String(params.conversationId ?? '');
  if (!conversationId) throw new Error('conversationId is required.');
  await openConversation(conversationId);

  const limit = Math.max(1, Math.min(100, Number(params.limit) || 50));
  const deadline = Date.now() + 15_000;
  const readMessageState = () =>
    window.reduxStore.getState().conversations.messagesByConversation[conversationId];
  let messageState = readMessageState();
  while (!messageState && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 100));
    messageState = readMessageState();
  }
  if (!messageState) return [];

  const lookup = window.reduxStore.getState().conversations.messagesLookup;
  const ids = messageState.messageIds.slice(-limit);
  return ids
    .map(id => lookup[id])
    .filter(Boolean)
    .map(message => serialiseMessage(message as unknown as Record<string, unknown>));
}


function audioBufferToWav(audioBuffer: AudioBuffer): Uint8Array {
  const targetSampleRate = 16_000;
  const frameCount = Math.ceil(audioBuffer.duration * targetSampleRate);
  const dataBytes = frameCount * 2;
  const output = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(output);
  const writeText = (offset: number, value: string): void => {
    for (let index = 0; index < value.length; index += 1) {
      view.setUint8(offset + index, value.charCodeAt(index));
    }
  };

  writeText(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeText(8, 'WAVE');
  writeText(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, targetSampleRate, true);
  view.setUint32(28, targetSampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeText(36, 'data');
  view.setUint32(40, dataBytes, true);

  const channels = audioBuffer.numberOfChannels;
  const sourceRate = audioBuffer.sampleRate;
  const channelData = Array.from(
    { length: channels },
    (_, channel) => audioBuffer.getChannelData(channel)
  );
  for (let frame = 0; frame < frameCount; frame += 1) {
    const sourcePosition = (frame * sourceRate) / targetSampleRate;
    const sourceIndex = Math.floor(sourcePosition);
    const fraction = sourcePosition - sourceIndex;
    let sample = 0;
    for (const channel of channelData) {
      const left = channel[Math.min(sourceIndex, channel.length - 1)] ?? 0;
      const right = channel[Math.min(sourceIndex + 1, channel.length - 1)] ?? left;
      sample += left + (right - left) * fraction;
    }
    sample /= channels;
    const clamped = Math.max(-1, Math.min(1, sample));
    const pcm = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
    view.setInt16(44 + frame * 2, pcm, true);
  }
  return new Uint8Array(output);
}

async function getVoiceAttachment(
  params: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const conversationId = String(params.conversationId ?? '');
  const messageId = String(params.messageId ?? '');
  const attachmentIndex = Number(params.attachmentIndex);
  if (!conversationId || !messageId || !Number.isInteger(attachmentIndex) || attachmentIndex < 0) {
    throw new Error('A valid conversation, message, and audio attachment are required.');
  }

  const state = window.reduxStore.getState();
  const message = state.conversations.messagesLookup[messageId] as
    | (Record<string, unknown> & { attachments?: Array<Record<string, unknown>> })
    | undefined;
  if (!message || message.conversationId !== conversationId) {
    throw new Error('The selected voice message is no longer available.');
  }
  const attachment = message.attachments?.[attachmentIndex];
  if (!attachment) throw new Error('The selected voice attachment is unavailable.');
  const contentType = String(attachment.contentType ?? '');
  if (!contentType.startsWith('audio/') && attachment.isVoiceMessage !== true) {
    throw new Error('The selected attachment is not an audio message.');
  }
  if (typeof attachment.path !== 'string' || !attachment.path) {
    throw new Error('This voice message has not finished downloading in Signal yet. Try again shortly.');
  }

  const url = getLocalAttachmentUrl(
    attachment as unknown as Parameters<typeof getLocalAttachmentUrl>[0]
  );
  const response = await fetch(url);
  if (!response.ok) throw new Error('Signal could not open the encrypted voice attachment.');
  const encryptedOrPlainAudio = await response.arrayBuffer();
  const AudioContextConstructor = window.AudioContext;
  if (!AudioContextConstructor) throw new Error('This desktop runtime does not support local audio decoding.');

  const context = new AudioContextConstructor();
  let decoded: AudioBuffer;
  try {
    decoded = await context.decodeAudioData(encryptedOrPlainAudio.slice(0));
  } finally {
    await context.close().catch(() => undefined);
  }
  if (!Number.isFinite(decoded.duration) || decoded.duration <= 0 || decoded.duration > 600) {
    throw new Error('Voice messages must be no longer than 10 minutes for local transcription.');
  }
  const audioBytes = audioBufferToWav(decoded);
  if (audioBytes.byteLength > 24 * 1024 * 1024) {
    throw new Error('The converted voice message exceeds the 24 MB local processing limit.');
  }

  return {
    audioBytes,
    fileName: typeof attachment.fileName === 'string' ? attachment.fileName : 'voice-message.wav',
    contentType: 'audio/wav',
    duration: decoded.duration,
  };
}

async function dispatchRequest(
  method: string,
  params: Record<string, unknown>
): Promise<unknown> {
  if (method === 'getStatus' || method === 'ping') return getStatus();
  if (method === 'startLink') {
    const state = window.reduxStore.getState();
    if (state.user?.ourAci) return { alreadyLinked: true };
    await window.reduxActions.installer.startInstaller();
    return getStatus();
  }
  if (method === 'getConversations') return getConversations();
  if (method === 'getMessages') return getMessages(params);
  if (method === 'getVoiceAttachment') return getVoiceAttachment(params);
  if (method === 'openConversation') {
    const conversationId = String(params.conversationId ?? '');
    if (!conversationId) throw new Error('conversationId is required.');
    await openConversation(conversationId);
    return { opened: true };
  }
  if (method === 'sendMessage') {
    const conversationId = String(params.conversationId ?? '');
    const text = String(params.translatedText ?? '');
    const originalText = String(params.originalText ?? text);
    const needsChineseToEnglish = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/u.test(originalText);
    if (needsChineseToEnglish && (
      params.translationVerified !== true ||
      params.translationModel !== 'translategemma-4b'
    )) {
      throw new Error('Chinese messages require a verified TranslateGemma 4B translation before sending.');
    }
    if (!conversationId || !text.trim() || !originalText.trim()) {
      throw new Error('conversationId and message text are required.');
    }
    if (text.length > 10_000 || originalText.length > 5_000) {
      throw new Error('Message exceeds the supported character limit.');
    }
    const sentAt = Date.now();
    await window.reduxActions.composer.sendMultiMediaMessage(conversationId, {
      message: text,
      timestamp: sentAt,
    });
    return { queued: true, sentAt };
  }
  throw new Error('Unsupported Signal agent method: ' + method);
}

function attachAgentBridge(): void {
  if (attached || !window.reduxStore) return;
  attached = true;

  ipcRenderer.on(
    'next-stop-ashore:agent-request',
    (_event, request: AgentRequest) => {
      void dispatchRequest(request.method, request.params ?? {})
        .then(result => {
          ipcRenderer.send('next-stop-ashore:agent-response', {
            id: request.id,
            ok: true,
            result,
          });
        })
        .catch(error => {
          ipcRenderer.send('next-stop-ashore:agent-response', {
            id: request.id,
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          });
        });
    }
  );

  let previous = window.reduxStore.getState();
  window.reduxStore.subscribe(() => {
    const next = window.reduxStore.getState();
    if (next.user !== previous.user || next.installer !== previous.installer) {
      ipcRenderer.send('next-stop-ashore:agent-event', {
        name: 'account-state-changed',
        payload: getStatus(),
      });
    }
    if (next.conversations?.conversationLookup !== previous.conversations?.conversationLookup) {
      ipcRenderer.send('next-stop-ashore:agent-event', {
        name: 'conversations-changed',
        payload: null,
      });
    }
    if (next.conversations?.messagesLookup !== previous.conversations?.messagesLookup) {
      ipcRenderer.send('next-stop-ashore:agent-event', {
        name: 'messages-changed',
        payload: null,
      });
      const oldMessages = previous.conversations?.messagesLookup ?? {};
      const newMessages = next.conversations?.messagesLookup ?? {};
      const newIds = Object.keys(newMessages).filter(id => !oldMessages[id]).slice(-32);
      for (const id of newIds) {
        const message = newMessages[id];
        if (!message || message.type !== 'incoming' || message.isErased || message.deletedForEveryone) {
          continue;
        }
        const receivedAt = message.received_at ?? message.sent_at;
        if (typeof receivedAt !== 'number' || Date.now() - receivedAt > 60_000 || receivedAt - Date.now() > 60_000) {
          continue;
        }
        ipcRenderer.send('next-stop-ashore:agent-event', {
          name: 'new-incoming-message',
          payload: { conversationId: message.conversationId, messageId: message.id, receivedAt },
        });
      }
    }
    previous = next;
  });

  ipcRenderer.send('next-stop-ashore:agent-renderer-ready');
}
