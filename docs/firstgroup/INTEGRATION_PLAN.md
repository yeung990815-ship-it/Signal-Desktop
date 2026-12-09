# FirstGroup Signal integration and release plan

## Repository and baseline

- Upstream: https://github.com/signalapp/Signal-Desktop
- Owner fork: https://github.com/yeung990815-ship-it/Signal-Desktop
- Working branch: `firstgroup/integration`
- Upstream base: `c1bd1e308ca5339577d55b7380f183ab3040bdcc`
- Product version: `2.0.0-alpha.1`
- License: `AGPL-3.0-only`

## Non-negotiable architecture

1. Keep Signal's official device-linking, protocol, cryptographic state, message transport, and database implementation.
2. Reuse Signal's existing conversation list, conversation view, composer, message timeline, search selectors, media gallery, and attachment handling.
3. Do not create a parallel Signal database, attachment store, message transport, or QR/linking implementation.
4. FirstGroup UI remains an additive layer around upstream components.
5. Translation is optional and asynchronous. A translation failure must never block or alter original message sending, receiving, or display.
6. Keep Signal account/profile data isolated using separate Electron userData directories.

## Implemented in the integration branch

- FirstGroup navigation tab and workspace shell.
- Shared-content view reusing Signal's native media gallery state and component, with media, audio, documents, and links tabs.
- Shared-content workspace tracks the loaded and pending conversation IDs, hides prior-conversation media during a switch, ignores stale asynchronous initial-load results, and preserves a newer gallery load when an unrelated background conversation unloads.
- Shared-content category buttons expose their selected state to assistive technology and visually indicate the active category.
- Media-gallery request invalidation is tracked in Redux state rather than performed as a reducer side effect; late results are rejected after a newer load, sort reset, or unload of the pending conversation. Unloading an unrelated conversation no longer clears the active gallery or a newer pending load. Focused reducer regression tests cover these cases.
- Per-message local translation UI using TranslateGemma 4B through llama.cpp on Windows CPU.
- Translation is asynchronous and does not replace or block Signal's original message transport.
- First-use model download with resumable partial files, SHA-256 verification, and per-message progress reporting.
- The 2.49GB model is intentionally excluded from the Windows installer; the small inference runtime and manifest are packaged.
- Isolated profile startup argument `--firstgroup-profile=<id>`, with a separate Signal userData directory for each profile.
- Windows profile launcher and parser tests.

## Remaining engineering and release gates

### 1. Windows installer
- Complete the Windows x64 NSIS build with the model excluded from the installer.
- Inspect the packaged `resources/local-ai` tree and verify that the model is not embedded.
- Publish the installer artifact and SHA-256 only after the build and package assertions pass.

### 2. Multi-account acceptance
- Test at least two independent profile IDs on one Windows machine.
- Link each profile to a different real Signal phone using Signal's official QR flow.
- Confirm databases, attachments, notifications, linked-device identities, and restart state remain isolated.
- Test simultaneous message send/receive and confirm one profile never displays another profile's conversations.
- Verify that the shared local translation model is downloaded once and can be used by both profiles.

### 3. Native messaging and media acceptance
- Test text, image, video, audio, files, GIFs, stickers, reactions, replies, edits, deletes, and read receipts.
- Test multiple different attachments in one message, pagination, media preview, and original-message navigation.
- Test search and exact navigation to the original message.
- Test offline/reconnect behavior and confirm no duplicate sends.

### 4. Translation acceptance
- Test Chinese-to-English and English-to-Chinese on short and long messages.
- Test names, numbers, dates, amounts, URLs, slang, punctuation, and mixed-language messages.
- Test interrupted downloads, resume, checksum failure, low disk space, model startup failure, and retry.
- Measure CPU, memory, UI responsiveness, and translation latency on representative employee computers.

### 5. Data safety and distribution
- Preserve existing Signal and legacy FirstGroup data; any migration must be explicit, backed up, and reversible.
- Do not overwrite the current employee installation until live-device acceptance passes.
- Review AGPL-3.0-only corresponding-source and notice obligations before distributing modified binaries.
- Clearly identify this as a customized FirstGroup build, not an official Signal release.

## Current status

- Writable fork and integration branch: available.
- FirstGroup workspace and local translation integration: present in source.
- Real Windows TranslateGemma CPU smoke test: passed in CI.
- Profile argument/parser test: passed in CI.
- Full Windows installer after removing the 2.49GB model from the payload: pending CI verification.
- Real phone linking, multi-profile send/receive, media, read receipts, search, restart recovery, and 24-hour stability: not yet accepted.
- Employee production release: not approved yet.
