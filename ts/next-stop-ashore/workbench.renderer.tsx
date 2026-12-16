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
  backupStep: string | null;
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

type Message = {
  id: string;
  conversationId: string;
  body: string | null;
  type: string;
  sentAt: number | null;
  receivedAt: number | null;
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
        history: '历史记录传输',
        messages: '消息',
        selectConversation: '选择一个会话开始沟通',
        inputPlaceholder: '输入中文或英文消息',
        send: '翻译并发送',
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
        history: 'History transfer',
        messages: 'Messages',
        selectConversation: 'Select a conversation',
        inputPlaceholder: 'Type a Chinese or English message',
        send: 'Translate and send',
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

  const send = async () => {
    if (!selectedAccount || !selectedConversationId || !draft.trim()) return;
    const originalText = draft.trim();
    setBusy(true);
    setError('');
    try {
      let outgoingText = originalText;
      if (isChinese(originalText)) {
        outgoingText = await window.nextStopAshore.translate(
          selectedAccount.id,
          originalText,
          'outgoing-' + Date.now(),
          'outgoing'
        );
      }
      await window.nextStopAshore.request(
        selectedAccount.id,
        'sendMessage',
        {
          conversationId: selectedConversationId,
          originalText,
          translatedText: outgoingText,
          translationVerified: true,
          translationModel: 'translategemma-4b',
        }
      );
      setDraft('');
      await refreshMessages();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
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
              {qr ? <img className="qr-code" src={qr} alt="Signal device-link QR code" /> : <div className="qr-placeholder">QR</div>}
              <strong>{words.notLinked}</strong>
              <p>{words.scan}</p>
              {selectedAccount?.backupStep && (
                <div className="backup-progress">
                  {words.history}: {selectedAccount.backupStep}
                  {selectedAccount.backupProgress && (
                    <progress
                      value={selectedAccount.backupProgress.currentBytes}
                      max={selectedAccount.backupProgress.totalBytes}
                    />
                  )}
                </div>
              )}
              <button className="primary-button" onClick={() => void startLink()} disabled={busy || !selectedAccount}>
                {words.startLink}
              </button>
              {selectedAccount?.error && <small className="error-text">{selectedAccount.error}</small>}
            </div>
          ) : (
            <div className="conversation-list">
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
                  setLoadingOlderMessages(true);
                  void window.nextStopAshore.request(
                    selectedAccount.id,
                    'getMessages',
                    { conversationId: selectedConversationId, limit: 80, loadOlder: true }
                  ).then(result => {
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
                    setError(cause instanceof Error ? cause.message : String(cause));
                  }).finally(() => setLoadingOlderMessages(false));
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
                    <time>{message.sentAt ? new Date(message.sentAt).toLocaleTimeString() : ''}</time>
                  </div>
                </article>
              );
            })}
          </div>
          <div className="composer">
            <textarea
              value={draft}
              onChange={event => setDraft(event.target.value)}
              onKeyDown={event => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault();
                  void send();
                }
              }}
              placeholder={words.inputPlaceholder}
              disabled={!selectedAccount?.linked || !selectedConversationId || busy}
            />
            <button className="primary-button" onClick={() => void send()} disabled={!draft.trim() || busy || !selectedConversationId}>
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
