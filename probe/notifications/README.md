# Quiet Screen: notification test (step 1)

Status: **run on Windows 11 Pro, build 26300, on 31 December 2026.** An ordinary app can't start a focus session. The checks by hand are still to do.

Goal: find out whether an ordinary app can silence notifications before a screen share, in a safe way.

## Run it

1. On a Windows 10 or 11 PC (not a work PC), copy `probe.ps1` to any folder.
2. Open **Windows PowerShell**, go to that folder, and run:

   ```powershell
   powershell -ExecutionPolicy Bypass -File .\probe.ps1
   ```

3. It writes `quiet-screen-notification-probe.txt` to your Desktop. Send that file back.

On its own the script only reads. Add `-ShowTestToast` to also pop one test notification, or `-TestFocusSession` to try starting a focus session for about 3 seconds.

## Then test by hand (about 5 minutes)

Each row: turn it on, send a test notification (`-ShowTestToast`), and note what happened.

| # | Try | Did the toast show? | Notes |
|---|---|---|---|
| 1 | Nothing on (baseline) | | |
| 2 | Focus session on, from the Action Center (Win+N) or the Focus button | | |
| 3 | Do Not Disturb / "Do not disturb" in Quick Settings | | |
| 4 | Windows' own rule: "When I'm duplicating my display" | | Turn on, then duplicate the screen |
| 5 | Teams, Zoom or Slack open, with its own pop-up | | Does the app's own pop-up still show? |

Also note: do calls and reminders still get through with each setting on?

## What the results decide

- **Focus session works for ordinary apps:** Quiet Screen can use it (plan step 1).
- **Only the Windows rule works:** Quiet Screen opens that settings page once, then uses the rule (plan step 2).
- **Neither works:** the card says "Do Not Disturb is off" with a button to the settings page (plan step 3). No hidden settings are touched.

## Results

| Check | Result |
|---|---|
| Windows version | Windows 11 Pro, build 26300 |
| `FocusSessionManager` found | Yes, and `IsSupported` is true |
| An ordinary app can start a focus session | **No.** "Access is denied. Feature com.microsoft.windows.focussessionmanager.1 is not available" |
| Windows' own rule works | Not tested yet (row 4 above) |
| Chat apps still show their own pop-ups | Not tested yet (row 5 above) |

Starting and ending a focus session is a [Limited Access Feature](https://learn.microsoft.com/en-us/uwp/api/windows.ui.shell.focussessionmanager): an app needs an unlock token that Microsoft approves. Microsoft's docs say an app can still [read whether a focus session is running](https://learn.microsoft.com/en-us/windows/apps/windows-app-sdk/applifecycle/focus-session), but that isn't the same as Do Not Disturb being on. We haven't tried reading it.

**Decision:** Quiet Screen opens the notification settings once, so you can switch on Windows' own rule. The card says notifications aren't silenced whenever it can't be sure they are.
