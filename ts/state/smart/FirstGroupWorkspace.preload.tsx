// Copyright 2026 FirstGroup contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useSelector } from 'react-redux';
import { SmartAllMedia } from './AllMedia.preload.tsx';
import { useMediaGalleryActions } from '../ducks/mediaGallery.preload.ts';
import { getMediaGalleryState } from '../selectors/mediaGallery.std.ts';
import { getLastChatTabConversationId } from '../selectors/nav.std.ts';
import type { MediaTabType } from '../../types/MediaItem.std.ts';

const TABS: ReadonlyArray<{ id: MediaTabType; label: string }> = [
  { id: 'media', label: 'Photos & videos' },
  { id: 'audio', label: 'Audio' },
  { id: 'documents', label: 'Files' },
  { id: 'links', label: 'Links' },
];

export function SmartFirstGroupWorkspace() {
  const conversationId = useSelector(getLastChatTabConversationId);
  const { tab: selectedTab } = useSelector(getMediaGalleryState);
  const { setTab } = useMediaGalleryActions();

  if (!conversationId) {
    return (
      <main className="FirstGroupWorkspace">
        <h1>FirstGroup Workspace</h1>
        <p>Open a Signal conversation first to view its shared media.</p>
      </main>
    );
  }

  return (
    <main className="FirstGroupWorkspace" aria-label="FirstGroup workspace">
      <header className="FirstGroupWorkspace__header">
        <h1>FirstGroup Workspace</h1>
        <p>Shared content from the currently selected Signal conversation.</p>
      </header>
      <nav className="FirstGroupWorkspace__mediaTabs" aria-label="Shared content types">
        {TABS.map(tab => (
          <button
            key={tab.id}
            type="button"
            aria-pressed={selectedTab === tab.id}
            onClick={() => setTab(tab.id)}
          >
            {tab.label}
          </button>
        ))}
      </nav>
      <section className="FirstGroupWorkspace__media" aria-label="Conversation shared content">
        <SmartAllMedia conversationId={conversationId} />
      </section>
    </main>
  );
}
