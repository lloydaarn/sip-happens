# Windows acceptance checklist

Run on two Windows PCs before distribution; record OS, display topology/scaling, application, and result for each case.

- Run the same installer on two Windows PCs without Node.js. On first launch, choose Admin on one PC and Client on the other. Verify Cancel leaves setup available on the next launch. Confirm the selected role survives restart and upgrade, then verify uninstall.
- Upgrade each legacy role using the shared installer. Choose the same role and verify the client reconnects with its saved pairing, the admin fingerprint stays the same, and both apps retain their settings.
- Set a one-minute schedule. Verify every monitor is covered and Escape/Alt+F4 cannot dismiss.
- Verify wrong password rejection and throttling; correct password closes every overlay.
- Pair with copied fingerprint; reject mismatched fingerprint, wrong/expired code, and revoked credentials.
- Unlock remotely; verify success appears only after client acknowledgment. Disconnect during delivery and verify disconnected/expired outcome.
- Enable **Show client reminders on this PC** in the admin dashboard. Verify the admin overlay follows scheduled and forced client reminders, closes on client snooze or disconnect, and allows the admin to unlock the same reminder on both PCs. With two clients, verify unlocking one leaves the other active. Confirm a fullscreen app on the admin PC keeps its display.
- Disconnect admin; complete a password unlock, reconnect, and verify stale commands cannot dismiss a newer reminder.
- Try simultaneous password and remote dismissal; verify only one next deadline.
- Restart while pending; verify reminder restored. Sleep past deadline; verify 15-second resume grace and only one reminder.
- Enable Game Mode with borderless game, exclusive game, and browser full-screen; verify spare-monitor overlay does not steal focus.
- Click password on spare display; verify game stays excluded. Unplug spare display; verify deferral.
- Exit full-screen; verify normal presentation after stabilization. Test mixed DPI, resolution changes, and multiple occupied displays.
- Verify private-network firewall behavior, startup checkbox and tray lifecycle.

Pending engineering follow-up: automated TLS pairing/revocation integration suite; installer signing and branded icon; preferred-monitor UI; schedule acknowledgment and persistence visibility in admin; heartbeat-based silent network failure detection; storage corruption recovery. Do not treat the manual acceptance criteria as completed by unit tests.

Version 0.1.8 two-PC acceptance: verify live countdown and due time on both PCs; change a client password and reject the old one; reset a forgotten password from the paired admin and verify it does not dismiss a reminder; apply a preferred spare monitor, test occupied/disconnected fallback; snooze once for exactly five minutes, restart the client during snooze, and verify the same reminder returns only while the admin is available. Check a second snooze is unavailable, expired/wrong-device commands are rejected, and management success appears only after acknowledgment.
