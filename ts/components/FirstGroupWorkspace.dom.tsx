// Copyright 2026 FirstGroup contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { JSX } from 'react';
import { useNavActions } from '../state/ducks/nav.std.ts';
import { NavTab } from '../types/Nav.std.ts';

export function FirstGroupWorkspace(): JSX.Element {
  const { changeLocation } = useNavActions();

  return (
    <main className="FirstGroupWorkspace" aria-labelledby="FirstGroupWorkspace__title">
      <header className="FirstGroupWorkspace__header">
        <h1 id="FirstGroupWorkspace__title">FirstGroup Workspace</h1>
        <p>Signal communication remains powered by the official Signal client.</p>
      </header>
      <section className="FirstGroupWorkspace__section" aria-labelledby="FirstGroupWorkspace__modules">
        <h2 id="FirstGroupWorkspace__modules">Workspace modules</h2>
        <ul>
          <li>
            <strong>Messages</strong>
            <span>Official Signal conversations, sending and receiving.</span>
          </li>
          <li>
            <strong>Media and links</strong>
            <span>Uses Signal's native media gallery and message attachments.</span>
          </li>
          <li>
            <strong>Search</strong>
            <span>Uses Signal's native message search and conversation navigation.</span>
          </li>
          <li>
            <strong>Translation</strong>
            <span>Not connected yet. Original messages remain unchanged.</span>
          </li>
        </ul>
      </section>
      <button
        type="button"
        onClick={() =>
          void changeLocation({
            tab: NavTab.Chats,
            details: { conversationId: undefined },
          })
        }
      >
        Open Signal chats
      </button>
    </main>
  );
}
