// Copyright 2026 Next Stop Ashore contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import QR from 'qrcode-generator';

type PublicAccount = {
  id: string;
  name: string;
  connected: boolean;
  linked: boolean;
  number: string | null;
  installerStep: string | null;
  provisioningUrl: string | null;
  provisioningUrlState: number | null;
  provisioningUrlError: string | null;
  installerError: string | null;
  isConfirmingDataDeletion: boolean;
  backupStep: string | null;
  backupError: string | null;
  backupProgress: { currentBytes: number; totalBytes: number } | null;
  error: string | null;
};

type Conversation = {
  id: string;
  title: string;
  type: string;
  groupId?: string | null;
  e164: string | null;
  serviceId?: string | null;
  isArchived?: boolean;
  isBlocked?: boolean;
  unreadCount: number;
  lastMessage?: { text?: string | null; timestamp?: number | null } | null;
  accountId?: string;
  accountName?: string;
};

type TranslationStatus = {
  runtimeAvailable: boolean;
  modelDownloaded: boolean;
  engineRunning: boolean;
  expectedModelBytes: number;
};

type MessageAttachment = {
  contentType: string | null;
  fileName: string | null;
  size: number | null;
  width: number | null;
  height: number | null;
  duration: number | null;
  caption: string | null;
  isVoiceMessage: boolean;
  attachmentUrl: null;
};

type Message = {
  id: string;
  conversationId: string;
  body: string | null;
  type: string;
  sentAt: number | null;
  receivedAt: number | null;
  attachments?: Array<MessageAttachment>;
};

type WorkbenchApi = {
  listAccounts: () => Promise<Array<PublicAccount>>;
  addAccount: (name: string) => Promise<PublicAccount>;
  startLink: (accountId: string) => Promise<PublicAccount>;
  request: (
    accountId: string,
    method: string,
    params?: Record<string, unknown>
  ) => Promise<unknown>;
  removeAccount: (accountId: string) => Promise<unknown>;
  restartAccount: (accountId: string) => Promise<PublicAccount>;
  translate: (accountId: string, text: string, requestId: string, priority?: 'outgoing' | 'incoming' | 'history') => Promise<string>;
  listTranslations: (accountId: string, conversationId: string) => Promise<Array<{
    messageId: string | null;
    sentAt: number | null;
    direction: 'incoming' | 'outgoing';
    originalText: string;
    translatedText: string;
  }>>;
  saveTranslation: (record: Record<string, unknown>) => Promise<unknown>;
  translationStatus: () => Promise<TranslationStatus>;
  onEvent: (callback: (event: unknown) => void) => () => void;
};

declare global {
  interface Window {
    nextStopAshore: WorkbenchApi;
  }
}

function isChinese(text: string): boolean {
  return /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/u.test(text);
}

function formatAttachmentSize(size: number | null): string {
  if (size == null || !Number.isFinite(size) || size <= 0) return '';
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = size;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 10 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

function qrImage(value: string): string {
  const qr = QR(0, 'M');
  qr.addData(value);
  qr.make();
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(
    qr.createSvgTag({ cellSize: 5, margin: 3 })
  );
}

function App(): ReactElement {
  const [accounts, setAccounts] = useState<Array<PublicAccount>>([]);
  const [selectedAccountId, setSelectedAccountId] = useState('');
  const [showAllAccounts, setShowAllAccounts] = useState(true);
  const [conversationSearch, setConversationSearch] = useState('');
  const [conversationFilter, setConversationFilter] = useState<'all' | 'contacts' | 'groups' | 'unread'>('all');
  const [showArchived, setShowArchived] = useState(false);
  const [showBlocked, setShowBlocked] = useState(false);
  const [conversations, setConversations] = useState<Array<Conversation>>([]);
  const [selectedConversationId, setSelectedConversationId] = useState('');
  const [messages, setMessages] = useState<Array<Message>>([]);
  const messageConversationKey = useRef('');
  const [hasOlderMessages, setHasOlderMessages] = useState(true);
  const [loadingOlderMessages, setLoadingOlderMessages] = useState(false);
  const [translations, setTranslations] = useState<Record<string, { originalText: string; translatedText: string }>>({});
  const conversationRefreshInFlight = useRef(false);
  const messageRefreshInFlight = useRef(false);
  const messageRefreshPending = useRef(false);
  const messageRequestVersion = useRef(0);
  const refreshMessagesRef = useRef<() => Promise<void>>(async () => undefined);
  const [draft, setDraft] = useState('');
  const [sendPreview, setSendPreview] = useState<{
    accountId: string;
    conversationId: string;
    accountLabel: string;
    recipientLabel: string;
    originalText: string;
    outgoingText: string;
  } | null>(null);
  const sendOperation = useRef(false);
  const draftRef = useRef('');
  draftRef.current = draft;
  const sendScopeRef = useRef('');
  const [accountName, setAccountName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [language, setLanguage] = useState<'zh' | 'en'>('zh');
  const [translationStatus, setTranslationStatus] = useState<TranslationStatus | null>(null);
  const translationInFlight = useRef(new Set<string>());

  useEffect(() => {
    let cancelled = false;
    const refresh = async () => {
      try {
        const status = await window.nextStopAshore.translationStatus();
        if (!cancelled) setTranslationStatus(status);
      } catch {
        if (!cancelled) setTranslationStatus(null);
      }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 5_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  const selectedAccount = useMemo(
    () => accounts.find(account => account.id === selectedAccountId),
    [accounts, selectedAccountId]
  );
  const selectedConversationKeyRef = useRef('');
  selectedConversationKeyRef.current = selectedAccount && selectedConversationId
    ? selectedAccount.id + ':' + selectedConversationId
    : '';
  useEffect(() => {
    setLoadingOlderMessages(false);
  }, [selectedAccountId, selectedConversationId]);
  sendScopeRef.current = !showAllAccounts && selectedAccount?.linked && selectedConversationId
    ? selectedAccount.id + ':' + selectedConversationId
    : '';
  useEffect(() => {
    setSendPreview(null);
  }, [selectedAccountId, selectedConversationId, showAllAccounts, draft]);

  const words = language === 'zh'
    ? {
        subtitle: '海外电商跨语言沟通工作台',
        accounts: '账号',
        add: '添加 Signal 账号',
        accountPlaceholder: '账号名称',
        conversations: '会话',
        allAccounts: '全部账号',
        searchConversations: '搜索联系人、群组或消息预览',
        filterAll: '全部',
        filterContacts: '联系人',
        filterGroups: '群组',
        filterUnread: '未读',
        showArchived: '显示已归档',
        showBlocked: '显示已屏蔽',
        groupLabel: '群组',
        contactLabel: '联系人',
        selectAccount: '先添加并关联一个 Signal 账号',
        notLinked: '请使用手机 Signal 扫描二维码完成设备关联',
        startLink: '生成关联二维码',
        scan: '打开手机 Signal，进入 设置 → 已关联设备 → 关联新设备',
        connected: '后台已连接',
        offline: '后台未连接',
        linked: '已关联',
        linking: '等待手机扫码',
        qrLoading: '正在连接 Signal 并生成二维码…',
        qrFailed: '二维码生成失败，请检查网络后重试。',
        qrRetry: '重新生成二维码',
        confirmDataDeletion: '确认并继续',
        cancelLink: '取消关联',
        dataDeletionWarning: 'Signal 检测到需要清除当前桌面端本地数据才能关联。只有确认可以清除本地数据后，才继续此操作。',
        backupFailed: '历史记录传输未完成',
        history: '历史记录传输',
        messages: '消息',
        selectConversation: '选择一个会话开始沟通',
        inputPlaceholder: '输入中文或英文消息',
        send: '预览待发送内容',
        confirmSend: '确认发送',
        cancelSend: '取消预览',
        sendFrom: '发送账号',
        sendTo: '接收会话',
        sendChanged: '账号、会话或原文已改变，请重新预览。',
        sendUncertain: '发送结果未确认，请先检查会话是否已有该消息，不要直接重试。',
        translating: '正在本地翻译…',
        empty: '暂无会话',
        noMessages: '还没有消息',
        loadOlder: '加载更早消息',
        loadingOlder: '正在加载…',
        model: '本地 TranslateGemma 4B',
        modelNote: '首次使用需准备本地模型和推理运行时',
        modelRunning: '本地推理运行中',
        modelReady: '本地模型已就绪',
        modelMissing: '本地运行时尚未准备',
        remove: '移除账号',
        restart: '重启连接',
        error: '操作未完成',
        original: '原文',
        translated: '译文',
        image: '图片',
        video: '视频',
        audio: '音频',
        file: '文件',
        attachmentUnavailable: '出于数据安全考虑，暂只能查看附件信息',
      }
    : {
        subtitle: 'Cross-language workspace for overseas commerce',
        accounts: 'Accounts',
        add: 'Add Signal account',
        accountPlaceholder: 'Account name',
        conversations: 'Conversations',
        allAccounts: 'All accounts',
        searchConversations: 'Search contacts, groups or message previews',
        filterAll: 'All',
        filterContacts: 'Contacts',
        filterGroups: 'Groups',
        filterUnread: 'Unread',
        showArchived: 'Show archived',
        showBlocked: 'Show blocked',
        groupLabel: 'Group',
        contactLabel: 'Contact',
        selectAccount: 'Add and link a Signal account first',
        notLinked: 'Scan the QR code with Signal on your phone',
        startLink: 'Generate link QR code',
        scan: 'Signal mobile: Settings → Linked Devices → Link New Device',
        connected: 'Agent connected',
        offline: 'Agent offline',
        linked: 'Linked',
        linking: 'Waiting for QR scan',
        qrLoading: 'Connecting to Signal and generating a QR code…',
        qrFailed: 'Could not generate a QR code. Check the connection and try again.',
        qrRetry: 'Generate a new QR code',
        confirmDataDeletion: 'Confirm and continue',
        cancelLink: 'Cancel linking',
        dataDeletionWarning: 'Signal says local desktop data must be deleted before this account can be linked. Continue only if you agree to clear the existing local data.',
        backupFailed: 'History transfer did not complete',
        history: 'History transfer',
        messages: 'Messages',
        selectConversation: 'Select a conversation',
        inputPlaceholder: 'Type a Chinese or English message',
        send: 'Preview message',
        confirmSend: 'Confirm send',
        cancelSend: 'Cancel preview',
        sendFrom: 'Sending account',
        sendTo: 'Recipient conversation',
        sendChanged: 'Account, conversation or draft changed. Preview again.',
        sendUncertain: 'Sending result is uncertain. Check the conversation before retrying.',
        translating: 'Translating locally…',
        empty: 'No conversations',
        noMessages: 'No messages yet',
        loadOlder: 'Load earlier messages',
        loadingOlder: 'Loading…',
        model: 'Local TranslateGemma 4B',
        modelNote: 'The local model and inference runtime are required',
        modelRunning: 'Local inference is running',
        modelReady: 'Local model is ready',
        modelMissing: 'Local runtime is not staged yet',
        remove: 'Remove account',
        restart: 'Restart connection',
        error: 'Action incomplete',
        original: 'Original',
        translated: 'Translation',
        image: 'Image',
        video: 'Video',
        audio: 'Audio',
        file: 'File',
        attachmentUnavailable: 'For data security, only attachment details are available',
      };

  const refreshAccounts = useCallback(async () => {
    try {
      const result = await window.nextStopAshore.listAccounts();
      setAccounts(result);
      if (
        !showAllAccounts &&
        result.length > 0 &&
        (!selectedAccountId || !result.some(account => account.id === selectedAccountId))
      ) {
        setSelectedAccountId(result[0]!.id);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [selectedAccountId, showAllAccounts]);

  const refreshConversations = useCallback(async () => {
    if (conversationRefreshInFlight.current) return;
    conversationRefreshInFlight.current = true;
    try {
      if (showAllAccounts) {
        const linkedAccounts = accounts.filter(account => account.linked);
        const groups = await Promise.all(linkedAccounts.map(async account => {
          const result = await window.nextStopAshore.request(account.id, 'getConversations');
          return (Array.isArray(result) ? result as Array<Conversation> : []).map(conversation => ({
            ...conversation,
            accountId: account.id,
            accountName: account.name,
          }));
        }));
        setConversations(groups.flat().sort((left, right) =>
          (right.lastMessage?.timestamp ?? 0) - (left.lastMessage?.timestamp ?? 0)
        ));
        return;
      }
      if (!selectedAccount?.linked) {
        setConversations([]);
        setSelectedConversationId('');
        setMessages([]);
        return;
      }
      const result = await window.nextStopAshore.request(
        selectedAccount.id,
        'getConversations'
      );
      setConversations(
        (Array.isArray(result) ? result as Array<Conversation> : []).map(conversation => ({
          ...conversation,
          accountId: selectedAccount.id,
          accountName: selectedAccount.name,
        }))
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      conversationRefreshInFlight.current = false;
    }
  }, [accounts, selectedAccount, showAllAccounts]);

  const refreshMessages = useCallback(async () => {
    if (showAllAccounts || !selectedAccount?.linked || !selectedConversationId) {
      messageRequestVersion.current += 1;
      messageRefreshPending.current = false;
      setMessages([]);
      return;
    }
    const requestVersion = ++messageRequestVersion.current;
    if (messageRefreshInFlight.current) {
      messageRefreshPending.current = true;
      return;
    }
    messageRefreshInFlight.current = true;
    try {
      const result = await window.nextStopAshore.request(
        selectedAccount.id,
        'getMessages',
        { conversationId: selectedConversationId, limit: 80 }
      ) as { messages?: Array<Message>; hasOlder?: boolean };
      const nextMessages = Array.isArray(result?.messages) ? result.messages : [];
      if (requestVersion !== messageRequestVersion.current) return;
      const conversationKey = selectedAccount.id + ':' + selectedConversationId;
      setMessages(previous => {
        const existing = messageConversationKey.current === conversationKey ? previous : [];
        messageConversationKey.current = conversationKey;
        const byId = new Map(existing.map(message => [message.id, message]));
        for (const message of nextMessages) byId.set(message.id, message);
        return Array.from(byId.values()).sort(
          (left, right) => (left.sentAt ?? 0) - (right.sentAt ?? 0)
        ).slice(-500);
      });
      setHasOlderMessages(result?.hasOlder !== false);
      const saved = await window.nextStopAshore.listTranslations(
        selectedAccount.id,
        selectedConversationId
      );
      if (requestVersion !== messageRequestVersion.current) return;
      const nextTranslations: Record<string, { originalText: string; translatedText: string }> = {};
      const translationKey = (messageId: string) =>
        selectedAccount.id + ':' + selectedConversationId + ':' + messageId;
      for (const item of saved) {
        const key = item.messageId || ('sentAt:' + String(item.sentAt));
        const record = { originalText: item.originalText, translatedText: item.translatedText };
        nextTranslations[translationKey(key)] = record;
        if (item.sentAt != null) {
          nextTranslations[translationKey('sentAt:' + String(item.sentAt))] = record;
        }
      }
      for (const message of nextMessages) {
        const record = nextTranslations[translationKey(message.id)] ||
          (message.sentAt != null
            ? nextTranslations[translationKey('sentAt:' + String(message.sentAt))]
            : undefined);
        if (record) nextTranslations[translationKey(message.id)] = record;
      }
      setTranslations(nextTranslations);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      messageRefreshInFlight.current = false;
      if (messageRefreshPending.current) {
        messageRefreshPending.current = false;
        window.setTimeout(() => void refreshMessagesRef.current(), 0);
      }
    }
  }, [selectedAccount, selectedConversationId, showAllAccounts]);
  refreshMessagesRef.current = refreshMessages;

  useEffect(() => {
    void refreshAccounts();
    // Events are the primary update path; this slower refresh is a recovery heartbeat.
    const timer = window.setInterval(() => void refreshAccounts(), 10_000);
    const unsubscribe = window.nextStopAshore.onEvent(rawEvent => {
      if (!rawEvent || typeof rawEvent !== 'object') return;
      const event = rawEvent as {
        name?: unknown;
        payload?: { accountId?: unknown; payload?: unknown };
      };
      const name = String(event.name ?? '');
      const accountId = String(event.payload?.accountId ?? '');
      const belongsToSelectedAccount = !accountId || accountId === selectedAccountId;

      if (
        name === 'account-state-changed' ||
        name === 'account-connected' ||
        name === 'account-reconnect-error' ||
        name === 'account-process-exited' ||
        name === 'account-process-error' ||
        name === 'account-start-error'
      ) {
        void refreshAccounts();
        void refreshConversations();
        return;
      }
      if (name === 'conversations-changed') {
        if (belongsToSelectedAccount || showAllAccounts) void refreshConversations();
        return;
      }
      if (name === 'messages-changed' || name === 'new-incoming-message') {
        if (belongsToSelectedAccount && !showAllAccounts) void refreshMessages();
        if (name === 'new-incoming-message' && (belongsToSelectedAccount || showAllAccounts)) {
          void refreshConversations();
        }
      }
    });
    return () => {
      window.clearInterval(timer);
      unsubscribe();
    };
  }, [refreshAccounts, refreshConversations, refreshMessages, selectedAccountId, showAllAccounts]);

  useEffect(() => {
    void refreshConversations();
    // Fallback for missed events or temporary IPC reconnects.
    const timer = window.setInterval(() => void refreshConversations(), 15_000);
    return () => window.clearInterval(timer);
  }, [refreshConversations]);

  useEffect(() => {
    void refreshMessages();
    // Fallback for missed message notifications.
    const timer = window.setInterval(() => void refreshMessages(), 15_000);
    return () => window.clearInterval(timer);
  }, [refreshMessages]);

  useEffect(() => {
    const run = async () => {
      const translationKey = (messageId: string) =>
        selectedAccountId + ':' + selectedConversationId + ':' + messageId;
      for (const message of messages) {
        const key = translationKey(message.id);
        if (
          message.type !== 'incoming' ||
          !message.body ||
          isChinese(message.body) ||
          translations[key] ||
          translationInFlight.current.has(key)
        ) {
          continue;
        }

        translationInFlight.current.add(key);
        try {
          const messageIndex = messages.findIndex(item => item.id === message.id);
          const isRecent = messageIndex >= Math.max(0, messages.length - 3);
          const translated = await window.nextStopAshore.translate(
            selectedAccountId,
            message.body,
            'incoming-' + message.id,
            isRecent ? 'incoming' : 'history'
          );
          await window.nextStopAshore.saveTranslation({
            accountId: selectedAccountId,
            conversationId: selectedConversationId,
            messageId: message.id,
            sentAt: message.sentAt,
            direction: 'incoming',
            originalText: message.body,
            translatedText: translated,
          });
          setTranslations(previous => ({
            ...previous,
            [key]: { originalText: message.body!, translatedText: translated },
          }));
        } catch (cause) {
          setError(cause instanceof Error ? cause.message : String(cause));
          break;
        } finally {
          translationInFlight.current.delete(key);
        }
      }
    };
    void run();
  }, [messages, translations, selectedAccountId, selectedConversationId]);

  const addAccount = async () => {
    const name = accountName.trim() || 'Signal ' + (accounts.length + 1);
    setBusy(true);
    setError('');
    try {
      const account = await window.nextStopAshore.addAccount(name);
      await refreshAccounts();
      setShowAllAccounts(false);
      setSelectedAccountId(account.id);
      setAccountName('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const prepareSend = async () => {
    if (busy || sendOperation.current || !selectedAccount?.linked || !selectedConversationId || !draft.trim() || showAllAccounts) return;
    const target = conversations.find(item => item.id === selectedConversationId && item.accountId === selectedAccount.id);
    if (!target || target.isBlocked) return;
    const accountId = selectedAccount.id;
    const conversationId = selectedConversationId;
    const key = accountId + ':' + conversationId;
    const originalText = draft.trim();
    sendOperation.current = true;
    setSendPreview(null);
    setBusy(true);
    setError('');
    try {
      const outgoingText = isChinese(originalText)
        ? await window.nextStopAshore.translate(accountId, originalText, 'outgoing-' + Date.now(), 'outgoing')
        : originalText;
      if (sendScopeRef.current !== key || draftRef.current.trim() !== originalText) {
        setError(words.sendChanged);
        return;
      }
      if (!outgoingText.trim()) throw new Error(words.error);
      setSendPreview({
        accountId,
        conversationId,
        accountLabel: [selectedAccount.name, selectedAccount.number].filter(Boolean).join(' · '),
        recipientLabel: [target.title, target.e164].filter(Boolean).join(' · '),
        originalText,
        outgoingText,
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      sendOperation.current = false;
      setBusy(false);
    }
  };

  const confirmSend = async () => {
    if (busy || sendOperation.current || !sendPreview) return;
    const preview = sendPreview;
    const key = preview.accountId + ':' + preview.conversationId;
    const target = conversations.find(item => item.id === preview.conversationId && item.accountId === preview.accountId);
    if (sendScopeRef.current !== key || draftRef.current.trim() !== preview.originalText || !target || target.isBlocked) {
      setSendPreview(null);
      setError(words.sendChanged);
      return;
    }
    sendOperation.current = true;
    setSendPreview(null);
    setBusy(true);
    setError('');
    try {
      await window.nextStopAshore.request(preview.accountId, 'sendMessage', {
        conversationId: preview.conversationId,
        originalText: preview.originalText,
        translatedText: preview.outgoingText,
        translationVerified: true,
        translationModel: 'translategemma-4b',
      });
      if (sendScopeRef.current === key && draftRef.current.trim() === preview.originalText) {
        setDraft('');
        await refreshMessages();
      }
    } catch {
      setError(words.sendUncertain);
    } finally {
      sendOperation.current = false;
      setBusy(false);
    }
  };

  const startLink = async () => {
    if (!selectedAccount) return;
    setBusy(true);
    setError('');
    try {
      await window.nextStopAshore.startLink(selectedAccount.id);
      await refreshAccounts();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const confirmDataDeletion = async () => {
    if (!selectedAccount || !selectedAccount.isConfirmingDataDeletion) return;
    setBusy(true);
    setError('');
    try {
      await window.nextStopAshore.request(selectedAccount.id, 'confirmDataDeletion');
      await refreshAccounts();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const cancelLink = async () => {
    if (!selectedAccount) return;
    setBusy(true);
    try {
      await window.nextStopAshore.request(selectedAccount.id, 'cancelLink');
      await refreshAccounts();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const removeAccount = async () => {
    if (!selectedAccount) return;
    setBusy(true);
    try {
      await window.nextStopAshore.removeAccount(selectedAccount.id);
      setSelectedAccountId('');
      setSelectedConversationId('');
      await refreshAccounts();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const restartAccount = async () => {
    if (!selectedAccount) return;
    setBusy(true);
    try {
      await window.nextStopAshore.restartAccount(selectedAccount.id);
      await refreshAccounts();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const filteredConversations = conversations.filter(conversation => {
    const isGroup = String(conversation.type).toLocaleLowerCase().includes('group') ||
      Boolean(conversation.groupId);
    if (!showArchived && conversation.isArchived) return false;
    if (!showBlocked && conversation.isBlocked) return false;
    if (conversationFilter === 'groups' && !isGroup) return false;
    if (conversationFilter === 'contacts' && isGroup) return false;
    if (conversationFilter === 'unread' && conversation.unreadCount <= 0) return false;
    const query = conversationSearch.trim().toLocaleLowerCase();
    if (!query) return true;
    return [
      conversation.title,
      conversation.accountName,
      conversation.e164,
      conversation.serviceId,
      conversation.lastMessage?.text,
    ]
      .filter(Boolean)
      .some(value => String(value).toLocaleLowerCase().includes(query));
  });

  const provisioningUrl = selectedAccount?.provisioningUrl;
  const qr = provisioningUrl ? qrImage(provisioningUrl) : '';
  const linkErrorCode = selectedAccount?.provisioningUrlError || selectedAccount?.installerError;
  const linkErrorLabels: Record<string, string> = language === 'zh'
    ? {
        MaxRotations: '二维码刷新次数已达到上限，请重新生成。',
        Timeout: '等待扫码超时，请重新生成二维码。',
        Unknown: '关联过程中发生未知错误，请重试。',
        NetworkIssue: '网络或证书连接异常，请检查网络设置。',
        TooManyDevices: '已达到 Signal 允许的关联设备数量上限。',
        TooOld: '手机端或桌面端版本过旧，请先更新 Signal。',
        ConnectionFailed: '无法连接 Signal 服务，请检查网络。',
        QRCodeFailed: '二维码关联失败，请重新尝试。',
        UnsupportedVersion: '当前备份版本不受支持。',
        Retriable: '历史记录传输暂时失败，可以稍后重试。',
        Fatal: '历史记录传输失败，请检查 Signal 提供的恢复选项。',
        Canceled: '历史记录传输已取消。',
      }
    : {
        MaxRotations: 'The QR code reached its rotation limit. Generate a new one.',
        Timeout: 'QR scan timed out. Generate a new code.',
        Unknown: 'An unexpected linking error occurred. Try again.',
        NetworkIssue: 'A network or certificate connection issue occurred.',
        TooManyDevices: 'The Signal linked-device limit has been reached.',
        TooOld: 'The mobile or desktop Signal version is too old. Update Signal first.',
        ConnectionFailed: 'Could not connect to Signal. Check the network.',
        QRCodeFailed: 'QR linking failed. Please try again.',
        UnsupportedVersion: 'This backup version is not supported.',
        Retriable: 'History transfer temporarily failed. You can retry later.',
        Fatal: 'History transfer failed. Check the recovery options provided by Signal.',
        Canceled: 'History transfer was canceled.',
      };
  const linkErrorLabel = linkErrorCode ? linkErrorLabels[linkErrorCode] || String(linkErrorCode) : '';

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark">上</div>
          <div>
            <div className="brand-name">下一站：上岸</div>
            <div className="brand-subtitle">{words.subtitle}</div>
          </div>
        </div>
        <div className="topbar-actions">
          <span className="model-indicator">
            <span className={'pulse ' + (translationStatus?.engineRunning ? 'ready' : 'not-ready')} />
            {translationStatus?.engineRunning
              ? words.modelRunning
              : translationStatus?.modelDownloaded && translationStatus.runtimeAvailable
                ? words.modelReady
                : translationStatus?.runtimeAvailable
                  ? words.model
                  : words.modelMissing}
          </span>
          <button className="language-button" onClick={() => setLanguage(language === 'zh' ? 'en' : 'zh')}>
            {language === 'zh' ? 'English' : '中文'}
          </button>
        </div>
      </header>

      <div className="workspace">
        <aside className="accounts-panel">
          <div className="panel-heading">
            <span>{words.accounts}</span>
            <span className="count">{accounts.length}</span>
          </div>
          <div className="account-add">
            <input
              value={accountName}
              onChange={event => setAccountName(event.target.value)}
              placeholder={words.accountPlaceholder}
              maxLength={48}
            />
            <button disabled={busy} onClick={() => void addAccount()}>+</button>
          </div>
          <div className="account-list">
            <button
              className={'account-item ' + (showAllAccounts ? 'selected' : '')}
              onClick={() => {
                setShowAllAccounts(true);
                setSelectedAccountId('');
                setSelectedConversationId('');
                setMessages([]);
              }}
            >
              <span className="account-avatar">∞</span>
              <span className="account-copy"><strong>{words.allAccounts}</strong><small>{accounts.filter(account => account.linked).length} / {accounts.length}</small></span>
              <span className="status-dot online" />
            </button>
            {accounts.map(account => (
              <button
                key={account.id}
                className={'account-item ' + (selectedAccountId === account.id ? 'selected' : '')}
                onClick={() => {
                  setShowAllAccounts(false);
                  setSelectedAccountId(account.id);
                  setSelectedConversationId('');
                  setMessages([]);
                }}
              >
                <span className="account-avatar">{account.name.slice(0, 1).toUpperCase()}</span>
                <span className="account-copy">
                  <strong>{account.name}</strong>
                  <small>{account.number || (account.linked ? words.linked : words.linking)}</small>
                </span>
                <span className={'status-dot ' + (account.connected ? 'online' : '')} />
              </button>
            ))}
            {accounts.length === 0 && <div className="empty-hint">{words.selectAccount}</div>}
          </div>
          {selectedAccount && (
            <div className="account-actions">
              <button onClick={() => void restartAccount()} disabled={busy}>{words.restart}</button>
              <button onClick={() => void removeAccount()} disabled={busy}>{words.remove}</button>
            </div>
          )}
          <div className="privacy-note">
            <strong>{words.model}</strong>
            <span>{translationStatus?.engineRunning ? words.modelRunning : translationStatus?.modelDownloaded ? words.modelReady : translationStatus?.runtimeAvailable ? words.modelNote : words.modelMissing}</span>
          </div>
        </aside>

        <section className="conversations-panel">
          <div className="panel-heading">
            <span>{words.conversations}</span>
            <span className="count">{conversations.length}</span>
          </div>
          <div className="conversation-search-wrap">
            <input
              className="conversation-search"
              value={conversationSearch}
              onChange={event => setConversationSearch(event.target.value)}
              placeholder={words.searchConversations}
            />
            <div className="conversation-filters" role="group" aria-label={words.conversations}>
              {([
                ['all', words.filterAll],
                ['contacts', words.filterContacts],
                ['groups', words.filterGroups],
                ['unread', words.filterUnread],
              ] as const).map(([value, label]) => (
                <button
                  key={value}
                  className={'conversation-filter ' + (conversationFilter === value ? 'active' : '')}
                  aria-pressed={conversationFilter === value}
                  onClick={() => setConversationFilter(value)}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="conversation-visibility">
              <label><input type="checkbox" checked={showArchived} onChange={event => setShowArchived(event.target.checked)} />{words.showArchived}</label>
              <label><input type="checkbox" checked={showBlocked} onChange={event => setShowBlocked(event.target.checked)} />{words.showBlocked}</label>
            </div>
          </div>
          {showAllAccounts ? (
            <div className="conversation-list">
              {filteredConversations.map(conversation => (
                <button
                  key={String(conversation.accountId) + ':' + conversation.id}
                  className={'conversation-item ' + (selectedConversationId === conversation.id ? 'selected' : '')}
                  onClick={() => {
                    setSelectedAccountId(conversation.accountId ?? '');
                    setShowAllAccounts(false);
                    setSelectedConversationId(conversation.id);
                  }}
                >
                  <span className="conversation-avatar">
                    {String(conversation.type).toLocaleLowerCase().includes('group') || conversation.groupId ? '群' : conversation.title.slice(0, 1)}
                  </span>
                  <span className="conversation-copy">
                    <strong>{conversation.title}</strong>
                    <small>{conversation.accountName} · {(String(conversation.type).toLocaleLowerCase().includes('group') || conversation.groupId) ? words.groupLabel : words.contactLabel} · {conversation.lastMessage?.text || conversation.e164 || ''}</small>
                  </span>
                  {conversation.unreadCount > 0 && <span className="unread">{conversation.unreadCount}</span>}
                </button>
              ))}
              {filteredConversations.length === 0 && <div className="empty-hint">{words.empty}</div>}
            </div>
          ) : !selectedAccount?.linked ? (
            <div className="link-card">
              <div className="link-status">{selectedAccount?.connected ? words.connected : words.offline}</div>
              {selectedAccount?.isConfirmingDataDeletion ? (
                <>
                  <strong>{words.dataDeletionWarning}</strong>
                  <div className="link-actions">
                    <button className="primary-button" onClick={() => void confirmDataDeletion()} disabled={busy}>
                      {words.confirmDataDeletion}
                    </button>
                    <button className="secondary-button" onClick={() => void cancelLink()} disabled={busy}>
                      {words.cancelLink}
                    </button>
                  </div>
                </>
              ) : (
                <>
                  {qr
                    ? <img className="qr-code" src={qr} alt="Signal device-link QR code" />
                    : <div className="qr-placeholder">{selectedAccount?.provisioningUrlState === 0 ? words.qrLoading : 'QR'}</div>}
                  <strong>{words.notLinked}</strong>
                  <p>{words.scan}</p>
                  {!qr && selectedAccount?.provisioningUrlState === 0 && <small>{words.qrLoading}</small>}
                  {linkErrorLabel && <small className="error-text">{linkErrorLabel}</small>}
                  <button className="primary-button" onClick={() => void startLink()} disabled={busy || !selectedAccount}>
                    {selectedAccount?.provisioningUrlState === 2 || linkErrorCode ? words.qrRetry : words.startLink}
                  </button>
                  {selectedAccount?.backupStep && (
                    <div className="backup-progress">
                      {words.history}: {selectedAccount.backupStep}
                      {selectedAccount.backupProgress && selectedAccount.backupProgress.totalBytes > 0 && (
                        <progress
                          value={selectedAccount.backupProgress.currentBytes}
                          max={selectedAccount.backupProgress.totalBytes}
                        />
                      )}
                      {selectedAccount.backupError && <small className="error-text">{words.backupFailed}: {linkErrorLabels[selectedAccount.backupError] || selectedAccount.backupError}</small>}
                    </div>
                  )}
                </>
              )}
              {selectedAccount?.error && <small className="error-text">{selectedAccount.error}</small>}
            </div>
          ) : (
            <div className="conversation-list">
              {selectedAccount?.backupStep && (
                <div className="backup-progress backup-progress-banner">
                  <strong>{words.history}: {selectedAccount.backupStep}</strong>
                  {selectedAccount.backupProgress && selectedAccount.backupProgress.totalBytes > 0 && (
                    <progress
                      value={selectedAccount.backupProgress.currentBytes}
                      max={selectedAccount.backupProgress.totalBytes}
                    />
                  )}
                  {selectedAccount.backupError && (
                    <small className="error-text">{words.backupFailed}: {linkErrorLabel || selectedAccount.backupError}</small>
                  )}
                </div>
              )}
              {filteredConversations.map(conversation => (
                <button
                  key={conversation.id}
                  className={'conversation-item ' + (selectedConversationId === conversation.id ? 'selected' : '')}
                  onClick={() => setSelectedConversationId(conversation.id)}
                >
                  <span className="conversation-avatar">{conversation.title.slice(0, 1)}</span>
                  <span className="conversation-copy">
                    <strong>{conversation.title}</strong>
                    <small>{conversation.lastMessage?.text || conversation.type}</small>
                    {conversation.accountName && <small>{conversation.accountName}</small>}
                  </span>
                  {conversation.unreadCount > 0 && <span className="unread">{conversation.unreadCount}</span>}
                </button>
              ))}
              {filteredConversations.length === 0 && <div className="empty-hint">{words.empty}</div>}
              {selectedAccount.backupStep && (
                <div className="backup-progress">
                  {words.history}: {selectedAccount.backupStep}
                  {selectedAccount.backupProgress && (
                    <progress value={selectedAccount.backupProgress.currentBytes} max={selectedAccount.backupProgress.totalBytes} />
                  )}
                </div>
              )}
            </div>
          )}
        </section>

        <main className="chat-panel">
          <div className="chat-heading">
            <div>
              <strong>{selectedConversationId ? conversations.find(item => item.id === selectedConversationId)?.title : words.messages}</strong>
              <small>{selectedAccount?.number || selectedAccount?.name || words.selectConversation}</small>
            </div>
            <span className={'connection-label ' + (selectedAccount?.connected ? 'connected' : '')}>
              {selectedAccount?.connected ? words.connected : words.offline}
            </span>
          </div>
          <div className="message-list">
            {!selectedConversationId && <div className="chat-empty">{words.selectConversation}</div>}
            {selectedConversationId && messages.length === 0 && <div className="chat-empty">{words.noMessages}</div>}
            {selectedConversationId && messages.length > 0 && hasOlderMessages && (
              <button
                className="secondary-button"
                disabled={loadingOlderMessages}
                onClick={() => {
                  if (!selectedAccount || loadingOlderMessages) return;
                  const requestKey = selectedAccount.id + ':' + selectedConversationId;
                  setLoadingOlderMessages(true);
                  void window.nextStopAshore.request(
                    selectedAccount.id,
                    'getMessages',
                    { conversationId: selectedConversationId, limit: 80, loadOlder: true }
                  ).then(result => {
                    if (selectedConversationKeyRef.current !== requestKey) return;
                    const page = result as { messages?: Array<Message>; hasOlder?: boolean };
                    const older = Array.isArray(page.messages) ? page.messages : [];
                    setMessages(previous => {
                      const byId = new Map(previous.map(message => [message.id, message]));
                      for (const message of older) byId.set(message.id, message);
                      return Array.from(byId.values()).sort(
                        (left, right) => (left.sentAt ?? 0) - (right.sentAt ?? 0)
                      ).slice(-500);
                    });
                    setHasOlderMessages(page.hasOlder === true);
                  }).catch(cause => {
                    if (selectedConversationKeyRef.current === requestKey) {
                      setError(cause instanceof Error ? cause.message : String(cause));
                    }
                  }).finally(() => {
                    if (selectedConversationKeyRef.current === requestKey) setLoadingOlderMessages(false);
                  });
                }}
              >
                {loadingOlderMessages ? words.loadingOlder : words.loadOlder}
              </button>
            )}
            {messages.map(message => {
              const outgoing = message.type === 'outgoing';
              const translation = translations[
                selectedAccountId + ':' + selectedConversationId + ':' + message.id
              ];
              return (
                <article key={message.id} className={'message-row ' + (outgoing ? 'outgoing' : 'incoming')}>
                  <div className="message-bubble">
                    {message.body && (
                      <div className="message-original">
                        <small>{words.original}</small>
                        {translation?.originalText || message.body}
                      </div>
                    )}
                    {translation?.translatedText && (
                      <div className="message-translation">
                        <small>{words.translated}</small>
                        {translation.translatedText}
                      </div>
                    )}
                    {message.attachments?.map((attachment, index) => {
                      // Do not load media URLs received from an Agent. Only
                      // metadata is permitted until scoped access is verified.
                      const contentType = (attachment.contentType || '').toLocaleLowerCase();
                      const isAudio = attachment.isVoiceMessage || contentType.startsWith('audio/');
                      const isImage = contentType.startsWith('image/');
                      const isVideo = contentType.startsWith('video/');
                      const kind = isAudio ? words.audio : isImage ? words.image : isVideo ? words.video : words.file;
                      const label = attachment.fileName || kind;
                      const size = formatAttachmentSize(attachment.size);
                      return (
                        <div className="message-attachment" key={message.id + ':attachment:' + index}>
                          <div className="message-file-card">
                            <span className="message-file-kind">{kind}</span>
                            <div className="message-file-details">
                              <strong>{label}</strong>
                              <small>{[size, attachment.contentType].filter(Boolean).join(' · ')}</small>
                            </div>
                            <small className="message-file-unavailable">{words.attachmentUnavailable}</small>
                          </div>
                          {attachment.caption && <div className="message-attachment-caption">{attachment.caption}</div>}
                        </div>
                      );
                    })}
                    <time>{message.sentAt ? new Date(message.sentAt).toLocaleTimeString() : ''}</time>
                  </div>
                </article>
              );
            })}
          </div>
          {sendPreview && (
            <div className="message-bubble" role="region" aria-label={words.send}>
              <div><strong>{words.sendFrom}:</strong> {sendPreview.accountLabel}</div>
              <div><strong>{words.sendTo}:</strong> {sendPreview.recipientLabel}</div>
              <div style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: '160px', overflowY: 'auto' }}>
                <small>{words.translated}</small>
                <div>{sendPreview.outgoingText}</div>
              </div>
              <button className="primary-button" onClick={() => void confirmSend()} disabled={busy}>{words.confirmSend}</button>
              <button onClick={() => setSendPreview(null)} disabled={busy}>{words.cancelSend}</button>
            </div>
          )}
          <div className="composer">
            <textarea
              value={draft}
              onChange={event => setDraft(event.target.value)}
              placeholder={words.inputPlaceholder}
              disabled={!selectedAccount?.linked || !selectedConversationId || busy}
            />
            <button className="primary-button" onClick={() => void prepareSend()} disabled={!draft.trim() || busy || !selectedAccount?.linked || !selectedConversationId || showAllAccounts}>
              {busy ? words.translating : words.send}
            </button>
          </div>
        </main>
      </div>

      {error && (
        <div className="toast-error" role="alert">
          <strong>{words.error}</strong>
          <span>{error}</span>
          <button onClick={() => setError('')}>×</button>
        </div>
      )}
    </div>
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('Workbench root element is missing.');
createRoot(root).render(<App />);
