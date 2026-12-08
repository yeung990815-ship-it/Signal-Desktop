# FirstGroup isolated Signal profiles

## Purpose

Signal Desktop owns the protocol database, cryptographic identity, attachments, and linked-device state. FirstGroup must not create a second writer for those resources.

The supported multi-open strategy is one official Signal Desktop process per account profile, with a distinct Electron `userData` directory per process. Signal's existing single-instance lock then applies independently to each profile.

## Launch

Start the installed Signal executable with a unique profile identifier:

```powershell
& "C:\Program Files\FirstGroup Signal\signal-desktop.exe" --firstgroup-profile=account-01
& "C:\Program Files\FirstGroup Signal\signal-desktop.exe" --firstgroup-profile=account-02
```

The two processes use separate directories under:

```
%APPDATA%\FirstGroup Signal Profiles\account-01
%APPDATA%\FirstGroup Signal Profiles\account-02
```

Use stable profile IDs containing 1-40 letters, digits, underscores, or hyphens. IDs are case-normalized. Path separators and traversal characters are rejected.

## Safety guarantees

- No profile argument: the existing Signal default userData path remains unchanged.
- Each profile gets a separate Signal database, attachment storage, cache, and cryptographic state.
- Reopening the same profile reuses that profile's state and Signal single-instance lock.
- A different profile gets a different userData path and can run at the same time.
- Legacy FirstGroup data is not read, copied, migrated, or overwritten by this mechanism.

## Current limitation

This commit adds the isolated profile startup primitive and its parser tests. It does not yet provide the finished account-manager UI, automatic profile creation/renaming, or the translation service. Those remain separate release gates. Do not treat profile argument support alone as completed multi-account acceptance.
