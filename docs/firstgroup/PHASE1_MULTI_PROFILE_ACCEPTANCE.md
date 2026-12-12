# Phase 1: isolated multi-profile acceptance

## Automated Windows CI gate

The Windows workflow runs `pnpm run test:firstgroup-profiles` against the actual Electron runtime and the same profile resolver used by `app/user_config.main.ts`.

The smoke test verifies:

1. Two different profile IDs can hold Electron single-instance locks at the same time.
2. Each profile resolves to a distinct `userData` directory.
3. A second launch using an already-running profile ID is rejected.
4. Rejecting the duplicate process does not terminate either active profile.

The test uses a temporary app-data root and deletes it after all Electron child processes exit. It does not read or alter an employee's real Signal data.

## Manual real-device acceptance still required

Automated CI cannot link employee phones or prove end-to-end Signal messaging. Before calling multi-account support accepted, test on a dedicated Windows machine with two different Signal phone accounts:

- [ ] Install the same candidate build in a clean Windows user profile.
- [ ] Create two named FirstGroup profiles.
- [ ] Link Profile A to Phone A using Signal's official QR flow.
- [ ] Link Profile B to Phone B using Signal's official QR flow.
- [ ] Confirm both desktop profiles remain connected simultaneously.
- [ ] Send and receive messages in both directions for both accounts.
- [ ] Confirm each profile shows only its own conversations, contacts, groups, and notifications.
- [ ] Send and receive an image and a file on each account.
- [ ] Close Profile A and confirm Profile B remains usable.
- [ ] Reopen Profile A and confirm its linked-device state and local history remain available.
- [ ] Restart Windows and confirm both profiles can be reopened independently.

Do not use production employee data for the first acceptance run. Do not migrate or delete existing Signal profile folders during this test.

## What passing CI does not prove

Passing the automated test proves Electron profile-path and single-instance-lock isolation. The CI runner is headless, so this test deliberately does not wait for a desktop window or Electron's interactive UI readiness. It does not prove QR linking, Signal server connectivity, history transfer, attachment synchronization, message delivery, window rendering, or long-duration stability. Those remain explicit manual release gates.
