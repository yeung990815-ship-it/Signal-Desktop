// Copyright 2026 FirstGroup contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { assert } from 'chai';

import {
  actions,
  getEmptyState,
  reducer,
} from '../../../state/ducks/mediaGallery.preload.ts';

describe('both/state/ducks/mediaGallery', () => {
  function getInitialLoadAction(requestId: number) {
    return {
      type: 'mediaGallery/INITIAL_LOAD',
      payload: {
        conversationId: 'conversation-new',
        requestId,
        media: [],
        audio: [],
        links: [],
        documents: [],
      },
    } as never;
  }

  it('ignores an initial load result from an outdated request', () => {
    const state = {
      ...getEmptyState(),
      pendingInitialLoadRequestId: 2,
      pendingInitialLoadConversationId: 'conversation-new',
    };

    const result = reducer(state, getInitialLoadAction(1));

    assert.strictEqual(result, state);
  });

  it('accepts the result from the currently pending initial load', () => {
    const state = {
      ...getEmptyState(),
      pendingInitialLoadRequestId: 2,
      pendingInitialLoadConversationId: 'conversation-new',
    };

    const result = reducer(state, getInitialLoadAction(2));

    assert.strictEqual(result.conversationId, 'conversation-new');
    assert.isUndefined(result.pendingInitialLoadRequestId);
    assert.isFalse(result.loading);
  });

  it('invalidates a pending initial load when the conversation is unloaded', () => {
    const state = {
      ...getEmptyState(),
      pendingInitialLoadRequestId: 2,
      pendingInitialLoadConversationId: 'conversation-new',
    };
    const unloaded = reducer(state, {
      type: 'CONVERSATION_UNLOADED',
      payload: { conversationId: 'conversation-new' },
    } as never);

    const result = reducer(unloaded, getInitialLoadAction(2));

    assert.isUndefined(result.conversationId);
    assert.isUndefined(result.pendingInitialLoadRequestId);
    assert.isUndefined(result.pendingInitialLoadConversationId);
    assert.strictEqual(result, unloaded);
  });

  it('ignores unload events for conversations outside the current gallery', () => {
    const state = {
      ...getEmptyState(),
      conversationId: 'conversation-current',
      pendingInitialLoadRequestId: 3,
      pendingInitialLoadConversationId: 'conversation-next',
    };

    const result = reducer(state, {
      type: 'CONVERSATION_UNLOADED',
      payload: { conversationId: 'conversation-background' },
    } as never);

    assert.strictEqual(result, state);
  });

  it('preserves a newer pending load when the previous conversation unloads', () => {
    const state = {
      ...getEmptyState(),
      conversationId: 'conversation-old',
      pendingInitialLoadRequestId: 3,
      pendingInitialLoadConversationId: 'conversation-new',
    };

    const result = reducer(state, {
      type: 'CONVERSATION_UNLOADED',
      payload: { conversationId: 'conversation-old' },
    } as never);

    assert.isUndefined(result.conversationId);
    assert.strictEqual(result.pendingInitialLoadRequestId, 3);
    assert.strictEqual(
      result.pendingInitialLoadConversationId,
      'conversation-new'
    );
    assert.isTrue(result.loading);
  });

  it('invalidates a pending initial load when the sort order changes', () => {
    const state = {
      ...getEmptyState(),
      pendingInitialLoadRequestId: 2,
      pendingInitialLoadConversationId: 'conversation-new',
    };

    const result = reducer(state, actions.setSortOrder('size'));

    assert.isUndefined(result.pendingInitialLoadRequestId);
    assert.isUndefined(result.pendingInitialLoadConversationId);
    assert.strictEqual(result.sortOrder, 'size');
  });

  it('rejects a late initial load result after the sort order changes', () => {
    const state = {
      ...getEmptyState(),
      pendingInitialLoadRequestId: 2,
      pendingInitialLoadConversationId: 'conversation-new',
    };

    const sorted = reducer(state, actions.setSortOrder('size'));
    const result = reducer(sorted, getInitialLoadAction(2));

    assert.strictEqual(result, sorted);
    assert.strictEqual(result.sortOrder, 'size');
    assert.isUndefined(result.conversationId);
  });
});
