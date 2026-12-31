# Quiet Screen: notification test (step 1)

Status: **not yet run on a real Windows PC.** The script has not been executed anywhere yet. Nothing below is proven until the table is filled in from a real run.

Goal: find out whether an ordinary app can silence notifications before a screen share, in a safe way.

## Run it

1. On a Windows 10 or 11 PC (not a work PC), copy `probe.ps1` to any folder.
2. Open **Windows PowerShell**, go to that folder, and run:

   ```powershell
   powershell -ExecutionPolicy Bypass -File .\probe.ps1
   ```

3. It writes `quiet-screen-notification-probe.txt` to your Desktop. Send that file back.

The script only reads. It does not change settings or turn anything on. Add `-ShowTestToast` to also pop one test notification.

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
| Probe ran on Windows | not yet |
| Windows version | |
| Focus session type found | |
| Focus session works for an ordinary app | |
| Windows rule works | |
| Test toast suppressed by focus session | |
| Chat apps still show their own pop-ups | |
| Decision | |
