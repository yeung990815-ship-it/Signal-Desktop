// Copyright 2026 Next Stop Ashore contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { ipcRenderer } from 'electron';
import { NavTab } from './types/Nav.std.ts';
import { getLocalAttachmentUrl } from './util/getLocalAttachmentUrl.std.ts';
import { isVoiceMessage } from './util/Attachment.std.ts';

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
    | { value?: unknown; loadingState?: unknown; error?: unknown }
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
    provisioningUrlError:
      typeof provisioningUrl?.error === 'string' ? provisioningUrl.error : null,
    installerError:
      typeof installer?.error === 'string' ? installer.error : null,
    isConfirmingDataDeletion: installer?.isConfirmingDataDeletion === true,
    backupStep: installer?.backupStep ?? null,
    backupError:
      typeof installer?.error === 'string' ? installer.error : null,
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
      groupId: conversation.groupId ?? null,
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
  const shouldHideContent = Boolean(message.isErased || message.deletedForEveryone);
  const attachments = !shouldHideContent && Array.isArray(rawAttachments)
    ? rawAttachments.map(attachment => {
        let attachmentUrl: string | null = null;
        if (typeof attachment.path === 'string') {
          try {
            // Reuse Signal's registered attachment:// protocol. Never expose the
            // underlying filesystem path to the separate workbench renderer.
            attachmentUrl = getLocalAttachmentUrl(
              attachment as Parameters<typeof getLocalAttachmentUrl>[0]
            );
          } catch {
            // A missing or unavailable local attachment remains a metadata-only card.
          }
        }
        return {
          contentType:
            typeof attachment.contentType === 'string'
              ? attachment.contentType
              : null,
          fileName:
            typeof attachment.fileName === 'string' ? attachment.fileName : null,
          size: typeof attachment.size === 'number' ? attachment.size : null,
          width: typeof attachment.width === 'number' ? attachment.width : null,
          height: typeof attachment.height === 'number' ? attachment.height : null,
          duration: typeof attachment.duration === 'number' ? attachment.duration : null,
          caption: typeof attachment.caption === 'string' ? attachment.caption : null,
          isVoiceMessage: isVoiceMessage(
            attachment as unknown as Parameters<typeof isVoiceMessage>[0]
          ),
          attachmentUrl,
        };
      })
    : [];
  return {
    id: message.id ?? null,
    conversationId: message.conversationId ?? null,
    body: shouldHideContent ? null : message.body ?? null,
    type: message.type ?? null,
    sentAt: message.sent_at ?? null,
    receivedAt: message.received_at ?? null,
    isErased: Boolean(message.isErased),
    attachments,
  };
}

async function getMessages(params: Record<string, unknown>): Promise<{ messages: Array<Record<string, unknown>>; hasOlder: boolean }> {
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
  if (!messageState) return { messages: [], hasOlder: false };

  if (params.loadOlder === true && messageState.messageIds.length > 0) {
    const oldestId = messageState.messageIds[0]!;
    const conversation = window.ConversationController.get(conversationId);
    if (!conversation) {
      throw new Error('Conversation is not available for history loading.');
    }
    // Await Signal's native database-backed pagination directly. The Redux action
    // wrapper intentionally returns immediately and cannot tell us when loading ends.
    await conversation.loadOlderMessages(oldestId);
    messageState = readMessageState() ?? messageState;
    const lookup = window.reduxStore.getState().conversations.messagesLookup;
    const ids = messageState.messageIds;
    return {
      messages: ids
        .map(id => lookup[id])
        .filter(Boolean)
        .map(message => serialiseMessage(message as unknown as Record<string, unknown>)),
      hasOlder: messageState.messageIds.length > 0 &&
        messageState.messageIds[0] !== oldestId,
    };
  }

  const lookup = window.reduxStore.getState().conversations.messagesLookup;
  const ids = messageState.messageIds.slice(-limit);
  return {
    messages: ids
      .map(id => lookup[id])
      .filter(Boolean)
      .map(message => serialiseMessage(message as unknown as Record<string, unknown>)),
    hasOlder: true,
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
  if (method === 'confirmDataDeletion') {
    const installer = window.reduxStore.getState().installer as unknown as Record<string, unknown>;
    if (installer.isConfirmingDataDeletion !== true) {
      throw new Error('Signal is not waiting for data-deletion confirmation.');
    }
    await window.reduxActions.installer.continueInstallWithDataDeletion();
    return getStatus();
  }
  if (method === 'cancelLink') {
    window.reduxActions.installer.cancelInstall();
    return getStatus();
  }
  if (method === 'getConversations') return getConversations();
  if (method === 'getMessages') return getMessages(params);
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
