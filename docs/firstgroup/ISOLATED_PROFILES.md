# FirstGroup isolated Signal profiles

## Purpose

Signal Desktop owns the protocol database, cryptographic identity, attachments, and linked-device state. FirstGroup must not create a second writer for those resources.

The supported multi-open strategy is one official Signal Desktop process per account profile, with a distinct Electron `userData` directory per process. Signal's existing single-instance lock then applies independently to that profile.

## Launch

The Windows installer places these files together in the application folder:

- `FirstGroup-Signal.exe`
- `FirstGroup-Accounts.cmd`

Double-click `FirstGroup-Accounts.cmd` to open the Windows account manager.

1. Select **Add account** and enter a stable profile ID such as `account-01`.
2. Select one or more profiles in the list.
3. Select **Launch selected** to start the chosen Signal instances.
4. Use **Open data folder** to inspect the isolated profile directories.

Use the same profile ID whenever you reopen an account. Creating a different ID creates a separate Signal profile. The **Default Signal account** entry launches the existing default Signal data directory.

The equivalent PowerShell commands are:

```powershell
& "C:\Program Files\FirstGroup Signal\FirstGroup-Signal.exe" --firstgroup-profile=account-01
& "C:\Program Files\FirstGroup Signal\FirstGroup-Signal.exe" --firstgroup-profile=account-02
```

Profile IDs accept 1-40 letters, digits, underscores, or hyphens. IDs are case-normalized. Path separators and traversal characters are rejected.

## Data isolation

Profiles use separate directories under:

```
%APPDATA%\FirstGroup Signal Profiles\account-01
%APPDATA%\FirstGroup Signal Profiles\account-02
```

Each profile therefore has its own Signal database, attachments, cache, cryptographic state, and linked-device identity. No profile argument leaves the existing default Signal userData path unchanged. Legacy FirstGroup data is not read, copied, migrated, or overwritten by this mechanism.

## Local translation model

The installer includes the small llama.cpp Windows CPU runtime, not the 2.49GB TranslateGemma model. On first translation, the app downloads the model from the configured public model host into:

```
%APPDATA%\FirstGroup Signal\local-ai\models
```

The model cache is shared across profiles on the same Windows user account, so four Signal profiles do not each need a separate 2.49GB copy. Downloads resume from a partial file, and the completed model is checked against its expected size and SHA-256 before use. Translation runs locally; message text is not sent to a translation API.

The first download requires an internet connection and approximately 2.49GB of free disk space. Later translations reuse the local model. The app displays download, verification, model-loading, and translation status.

## Current limitations and acceptance

- The Windows account manager can create named profiles, select multiple profiles, launch them, and open the profile data folder. Renaming, deleting, and live process-status management are not implemented.
- Phone QR linking, send/receive, history sync, read receipts, attachments, and restart recovery still require acceptance with real Signal phones and multiple Windows profiles.
- A profile argument and passing parser tests do not by themselves prove full multi-account acceptance.
- Do not overwrite an existing installation or migrate production data until the live-device acceptance checklist passes.
