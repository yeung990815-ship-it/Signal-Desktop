# FirstGroup integration plan

## Repository and baseline

- Upstream: https://github.com/signalapp/Signal-Desktop
- Owner fork: https://github.com/yeung990815-ship-it/Signal-Desktop
- Working branch: `firstgroup/integration`
- Baseline commit: `c1bd1e308ca5339577d55b7380f183ab3040bdcc`
- Baseline release: `8.40.0-alpha.1`
- Upstream license: `AGPL-3.0-only`

The fork was created successfully and the connected GitHub integration has push access to this repository. This branch currently points to the upstream baseline; the plan below is not a claim that FirstGroup features have already been integrated.

## Non-negotiable architecture

1. Keep Signal's official device-linking, protocol, cryptographic state, message transport, and database implementation.
2. Reuse Signal's existing conversation list, conversation view, composer, message timeline, search selectors, media gallery, and attachment handling.
3. Do not create a parallel Signal database, attachment store, message transport, or QR/linking implementation.
4. Any FirstGroup-specific UI must be an additive layer around supported upstream components.
5. Translation must be optional and asynchronous. A translation failure must never block or alter original message sending, receiving, or display.
6. Keep account/profile data isolated using Signal's own profile/storage boundaries.

## Integration sequence

### Phase 0: baseline safety
- Build this exact upstream commit without modifications.
- Run upstream lint and relevant test suites.
- Produce an unmodified Windows x64 baseline build.
- Verify official phone linking and basic send/receive before modifying the client.

### Phase 1: FirstGroup workspace shell
- Add a small, reversible workspace navigation entry.
- Keep existing Signal navigation and conversation routes unchanged.
- Add a feature flag so the workspace can be disabled during acceptance.
- Add UI tests for navigation and return-to-chat behavior.

### Phase 2: native media and search
- Reuse official media gallery state and components.
- Ensure each attachment has a stable upstream attachment identity.
- Reuse official search actions/selectors and exact message navigation.
- Test multiple attachments in one message, pagination, media preview, and original-message navigation.

### Phase 3: optional translation
- Add a background translation provider interface.
- Keep translation out of the message send/receive critical path.
- Preserve original content and provide a clear fallback on model errors.
- Measure CPU, memory and UI responsiveness.

### Phase 4: acceptance and release
- Test official phone linking, restart/relink persistence, send/receive, read receipts, history sync, attachments, search and notifications.
- Test the same account on two independent desktop installations.
- Verify no duplicate sends after offline/reconnect.
- Package Windows x64 installer and publish checksums.
- Preserve legacy FirstGroup data; any migration must be explicit, backed up and reversible.

## Release and distribution requirements

This fork is based on Signal Desktop and is licensed under AGPL-3.0-only. Before distributing modified binaries, review the license obligations for corresponding source availability and notices. Do not imply that a customized build is an official Signal release or misuse Signal trademarks.

## Current status

- Fork created: yes.
- Writable integration branch: yes.
- Push permission verified: yes.
- Upstream baseline inspected: yes.
- FirstGroup UI integration: not yet implemented.
- Real phone-link and send/receive acceptance on the customized build: not yet performed.
