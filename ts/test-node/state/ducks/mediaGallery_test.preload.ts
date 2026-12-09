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
    };

    const result = reducer(state, getInitialLoadAction(1));

    assert.strictEqual(result, state);
  });

  it('accepts the result from the currently pending initial load', () => {
    const state = {
      ...getEmptyState(),
      pendingInitialLoadRequestId: 2,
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
    };
    const unloaded = reducer(state, {
      type: 'CONVERSATION_UNLOADED',
      payload: { conversationId: 'conversation-new' },
    } as never);

    const result = reducer(unloaded, getInitialLoadAction(2));

    assert.isUndefined(result.conversationId);
    assert.isUndefined(result.pendingInitialLoadRequestId);
    assert.strictEqual(result, unloaded);
  });

  it('invalidates a pending initial load when the sort order changes', () => {
    const state = {
      ...getEmptyState(),
      pendingInitialLoadRequestId: 2,
    };

    const result = reducer(state, actions.setSortOrder('size'));

    assert.isUndefined(result.pendingInitialLoadRequestId);
    assert.strictEqual(result.sortOrder, 'size');
  });
});
