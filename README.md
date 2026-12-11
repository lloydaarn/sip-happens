# Sip Happens

Sip Happens is a hydration reminder for people who work from home and share a room or house with colleagues or a partner. When everyone is caught up in work, it's easy to forget to drink water. Sip Happens brings a water break onto the screen so you can remind each other to stay hydrated.

Install the Windows client on the PC that needs reminders. A colleague or partner uses the admin app on another PC on the same local network to set the schedule and acknowledge reminders. The reminder screen rotates through stock photos, hydration information and memes to give the nudge a little personality. You can also unlock a reminder with a local password. This is an application-level reminder, not a Windows security boundary.

## Screenshots

The client reminder screen with a stock photo:

![Sip Happens reminder with a stock photo of a tired woman beside her laptop and a hydration caption](docs/screenshots/reminder-stock-photo.png)

The same reminder screen with a cat meme:

![Sip Happens reminder with a cat meme encouraging you to drink water](docs/screenshots/reminder-meme.png)

## Download for Windows

Starting with version 0.1.9, use `Sip-Happens-Setup-<version>.exe` from [GitHub Releases](https://github.com/lloydaarn/sip-happens/releases) on both PCs. On first launch, choose **Admin** on the PC that manages reminders or **Client** on each PC that should receive them. Sip Happens remembers the choice and opens the dashboard to finish setup.

To upgrade from 0.1.8 or earlier, turn off launch at sign-in in the old app, then exit and uninstall it. Run the shared installer manually under the same Windows account and choose your previous role to reuse your settings and pairing. Enable launch at sign-in again in the new app if desired. On the admin PC, allow the new executable through Windows Firewall on private networks.

No Node.js or source checkout is needed. Both PCs should be on the same LAN. The installer is unsigned. Releases include `SHA256SUMS.txt` for verifying downloads.

## Run from source

Install Node.js 24, then run `npm.cmd ci`. Use `npm.cmd run client` on the client PC and `npm.cmd run admin` on the admin PC. Development uses separate role-specific Windows application-data directories.

1. Create a client password of at least 10 characters before reminders start.
2. On the admin, generate a pairing code. On the client, enter the admin LAN address, port 9443, the certificate fingerprint copied directly from the admin screen, and the code.
3. Allow the admin executable through Windows Firewall on **Private networks only**. Do not forward the port on your router. A DHCP reservation keeps the admin address stable.
4. Apply the schedule from the admin device card. The default interval is 120 minutes; equal active-hour boundaries mean all day. Pause suspends future reminders and preserves any current reminder.
5. Unlock the pending reminder from its device card. Only an acknowledged result confirms dismissal. Offline clients retain password fallback.

Game Mode defers on a single occupied monitor and uses a spare monitor when available. Detection samples visible borderless windows every two seconds, with a stabilization delay. Detector failure defers rather than covering a game. Disable Game Mode from the admin for a manual normal-mode override. Full-screen detection is heuristic; exclusive games and mixed-DPI configurations need hardware validation.

## Build and verify

- `npm.cmd run typecheck`
- `npm.cmd test`
- `npm.cmd run build`
- `npm.cmd run package`

The Windows installer is written to `release/Sip-Happens-Setup-<version>.exe`. Windows may show an unknown-publisher prompt.

## Storage and recovery

The role for your Windows account is saved in `%APPDATA%/sip-happens/role`. Settings and state are atomically replaced in `%APPDATA%/sip-happens-client/state.json` or `%APPDATA%/sip-happens-admin/state.json`. Credentials and the TLS private key use Electron safeStorage (Windows DPAPI). Passwords use salted asynchronous scrypt. Pairing codes last two minutes, allow at most ten attempts globally, and are consumed on success. Pairing is explicitly certificate-pinned before credentials are transmitted.

There is no universal recovery password. For this initial build, recovery requires the Windows account owner to exit the process and rename its state file, then set up and pair again. This discards its reminder state. Revoking a client invalidates its existing credential; re-pair explicitly to restore access. This account-owner recovery policy is appropriate to an application-level interruption, not tamper-proof enforcement.

## Release status

This is an initial implementation, pending acceptance testing. The automated tests cover reminder transitions, active hours, password verification, command rejection and display selection. They do not establish two-PC LAN interoperability or Windows focus behavior. See [acceptance checklist](docs/ACCEPTANCE.md). The admin port can be changed in its state file while stopped; the client pairing form accepts the selected port. Preferred display selection is supported by the settings schema but currently lacks a UI control.

Electron window isolation and inactive presentation follow the [Electron BrowserWindow documentation](https://www.electronjs.org/docs/latest/api/browser-window).

## Admin-controlled demo (0.1.3+)

Update both apps, pair the normal client, then open its device card in the admin. **Demo controls** sends events directly to that client; no extra app or password setup is needed. Controls explain when a client is offline or needs an update.

- Trigger reminder now, simulate full-screen, no spare display, exit full-screen, or simulate overdue resume.
- Use the regular Unlock current reminder button to test authenticated dismissal.
- End demo / restore schedule returns to the original reminder deadline and policy. A demo cannot start while a real reminder is pending; dismiss that reminder first.
- The client displays a Demo active banner and an End demo button, including on overlays. Demo also ends on connection loss or after five minutes without demo commands.
- Normal state is preserved on disk throughout the demo, so restarting restores the real schedule. Password fallback works if already configured; admin unlock and End demo do not require a new password.
- Command outcomes show pending, acknowledged, rejected, expired or disconnected. Only acknowledgment confirms the client applied a demo event.
- Display simulation uses actual monitors: one occupied monitor means no spare display. Disconnect simulation is omitted because the admin needs its connection to control and end the demo.

## Show client reminders on the admin PC

Starting with version 0.1.10, enable **Show client reminders on this PC** in the admin dashboard. The option is off by default. The admin overlay follows connected clients while their reminders are showing. A client that snoozes, disconnects, or has to wait for a spare display drops out of the admin overlay. Game Mode also applies to the admin's own displays. Click the client's unlock button on the admin overlay to clear that reminder from both PCs.

## Automatic updates and startup (0.1.1+)

Install 0.1.1 manually once on each PC: 0.1.0 has no updater. Installed apps check GitHub Releases after ten seconds and every hour, download newer stable releases, and install on an explicit tray Exit. Closing the main window hides it; it does not quit or install an update. A downloaded update also offers Restart and install; pending client reminders must be dismissed first. Updates never force a restart while the app is running.

Enable **Launch minimized to tray at Windows sign-in** in each installed app. Startup uses `--startup` to keep the dashboard hidden; reminder overlays still appear when due. Open the dashboard from the tray or launch the shortcut again. Demo mode does not register sign-in or download updates.

Both roles use the same GitHub update channel starting with 0.1.9. For a release, bump `package.json` and `package-lock.json`, test, and build the installer. The release contains the EXE, its blockmap and `latest.yml`. `scripts/publish-release.py` uploads those files and the checksums to a draft before publishing.

If startup fails to decrypt credentials, the app now reports the error and exits. Preserve the state file before recovery; do not delete paired-device state casually. Windows-protected credentials may not transfer between test/installed builds or Windows accounts.

The version appears at the top of every app screen. Admin **Force update admin and clients now** queues a request for every paired client and immediately checks the admin. Connected clients check immediately; offline requests persist until reconnect. Each app downloads the latest stable release and restarts as soon as ready, even during a pending reminder (saved state restores it). This explicit action can interrupt the app; regular automatic checks still wait for Exit. The device card shows the last reported client version and update status. An accepted request is not proof installation completed: verify its version after reconnection. Clients older than 0.1.1 must first be upgraded manually.

## Reporting connection problems (0.1.2+)

Open **Connection diagnostics** on both PCs. It shows the current error code, attempted endpoint, timestamps, attempt count, retry time and suggested next step. **Copy diagnostic report** copies a bounded history from this session together with app/OS version. Review it before sharing: it includes the LAN address, but no passwords, pairing codes, device tokens, private keys or arbitrary server error text.

Update both apps for explicit expired-code, invalid-code, attempt-limit and revoked-device rejection messages. Older admins may only produce CLOSED. REFUSED means the destination rejected the TCP connection; TIMEOUT suggests checking network/firewall settings but does not diagnose a firewall by itself. FINGERPRINT and AUTH_REJECTED stop automatic retries until you correct the pairing. Game Mode detection errors are displayed separately and cannot erase connection diagnostics.

## Reminder presentation (0.1.4+)

Normal reminders use a borderless fullscreen window per display, above the taskbar. The left third contains reminder status and password unlock; the right two thirds displays bundled stock photographs illustrating thirst, fatigue and headache with general NHS-based symptom captions. Photos are posed illustrations, not diagnoses of the pictured people. Credits and sources are in docs/PHOTO_CREDITS.md. Slides rotate every 5 seconds, with Pause, Next and direct slide controls. Reduced-motion preferences start the slideshow paused and disable transitions.

Trigger reminder now in the admin demo explicitly returns to normal all-display mode. To test a spare display, trigger a reminder first, then simulate full-screen or no-spare-display placement. Game Mode continues to exclude occupied displays.


Version 0.1.5 adds five user-supplied memes (including the thirst replacement) as uncropped, image-only slides with no app-added captions. Slideshow controls live in the left panel so nothing covers meme text. The supplied headache image replaces the previous stock photo.


Version 0.1.6 slideshow order: chart, meme-2, headache, meme-3, fatigue, meme-1. The user-supplied chart displays in full without added captions. Meme-4 and thirst have been removed.


Version 0.1.6 also makes Restart and install and admin-forced updates silent: NSIS runs without the setup wizard and reopens the app after installation. Normal install-on-exit already uses the updater's silent path. The update into 0.1.6 may still show the wizard when initiated by an older app; silent restarts take effect once 0.1.6 is installed. Windows elevation prompts can still appear for installations requiring administrator access.


After role setup, Sip Happens starts hidden in the tray on manual launches, sign-in and post-update restarts. Click the tray icon or its **Open Sip Happens** menu item to open the dashboard. Reminder overlays still display when due. The tray icon is a blue water droplet. Windows may place it in the hidden-icons menu.


The interface now uses a water-blue palette and native Segoe UI typography across both apps and the reminder overlay, with a simpler reminder heading.

## Version 0.1.7

- Slideshow advances every five seconds.
- Each connected client card has Force reminder now beside Unlock. It creates a real pending reminder immediately even outside active hours or while future reminders are paused, without stacking another reminder. Dismissal uses the normal password or authenticated admin unlock. Game Mode placement still applies, and repeated forces keep the same reminder ID. Force commands are validated, expire, reject duplicate delivery, and report acknowledgment rather than assuming success.
- Game Mode is always on for normal and forced reminders. Existing off preferences are migrated on load; schedule updates cannot disable it. A fullscreen app keeps its monitor, a spare display gets a fullscreen overlay without focus activation, and no spare display means deferral. With no fullscreen app, all monitors are covered. Explicit demo display simulations remain available for testing; Trigger reminder now returns to automatic detection.
- Overlays enter native fullscreen after being shown and reassert their position above the taskbar after the transition. Both new and existing overlay windows use the same presentation code.
- A real reminder remains pending while the admin is offline until password/admin dismissal. Demo reminders are temporary and restore normal scheduling on disconnect or after five minutes.

Validation: `npm.cmd test`, `npm.cmd run typecheck`, `npm.cmd run build`. The optional local Windows presentation check is `electron scripts/smoke-overlay.cjs` (using the local node_modules Electron executable); it briefly shows test windows, checks the bottom-of-display pixel belongs to the overlay, and checks spare-monitor focus when two displays are available. It does not change pairing or saved app state.


## Version 0.1.8: admin availability

New scheduled reminders wait for an authenticated, responsive admin connection. Deadlines are retained while offline; reconnecting can create at most one overdue reminder during active hours, subject to pause and resume grace. A real reminder already pending is retained, but its overlays close while the admin is unavailable, including after an offline restart. On reconnect, the same reminder returns using normal Game Mode placement; it is not acknowledged or replaced. Temporary demos still end on disconnection. WebSocket ping/pong health checks run every five seconds and time out an unanswered ping after five seconds; a silent network failure can take roughly ten seconds to detect. Resume/wake timer delays can extend detection, so scheduling also checks monotonic heartbeat age. Control pongs work with older app versions. Update both apps to version 0.1.8 to enable this behavior.

## Version 0.1.8: client management

1. **Live countdown:** each admin client card shows time to the next reminder, the next due time, or its paused/offline/outside-hours/pending/deferred/snoozed status. Countdown intervals are reported by the client and adjusted for time since receipt, so the two PCs do not need identical clock settings. Disconnected clients do not display a live countdown.
2. **Password management:** open Change local password in the client and supply the current password plus a new password and confirmation. The paired admin can open Reset forgotten client password on the client card and set a replacement while the client is connected. No old password is required for this authenticated recovery path. Password changes/reset do not unlock reminders. Hashing is asynchronous, failed current-password attempts are throttled, and password operations cannot race. New passwords are sent over the pinned TLS connection and are excluded from admin command history, status and events.
3. **Preferred monitor:** open Schedule and preferred monitor on an admin device card. Select a reported display or Automatic selection. A busy or disconnected preferred display falls back to another spare monitor; with none available, the reminder defers. Normal presentation still covers all displays when no fullscreen app is detected. Paired client schedule settings are read-only and the admin form reflects the client's actual reported settings. Schedule changes are confirmed through Command outcomes.
4. **Five-minute snooze:** the client overlay and admin client card have Snooze 5 minutes. It hides the current reminder for five minutes while retaining its ID. It is available once per reminder and survives client restart. Durations above 300 seconds and repeated extensions are rejected. After the snooze expires, offline suspension and Game Mode placement still apply. Force reminder now can end a snooze early; it does not grant another snooze. Demo reminders cannot be snoozed.

These controls require an updated client. Management commands are authenticated, device-specific, expiring and replay-protected, with pending/acknowledged/rejected/disconnected/expired outcomes. Acknowledgment is required to confirm remote changes. An interval change reschedules the next deadline from application time if no reminder is pending; a pending reminder is preserved.

Validation includes `npm.cmd test` and `node scripts/smoke-management.cjs`. The integration script creates temporary isolated profiles and uses real Electron IPC and loopback TLS to verify countdown, displayed controls, monitor configuration, password change/reset, acknowledgment, snooze and offline suspension. It does not modify installed application profiles. Both apps must run version 0.1.8 or newer for all management controls.
