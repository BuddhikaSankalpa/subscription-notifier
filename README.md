# Subscription Alert

A monthly renewal calendar for up to five accounts, including the original owner. The public list contains display names and selection IDs. Anyone who can reach it can register until the slots fill. Choose names suitable for public display.

## Accounts and privacy

Names are trimmed, limited to 1–40 characters and compared after Unicode NFKC normalization and lowercasing. New passwords must contain 5–256 characters. The migration accepts the existing owner's original password even if it predates this minimum. Change a short password in Account settings after verifying the migration. Passwords use Node's asynchronous scrypt with a random 16-byte salt and versioned parameters (N=131072, r=8, p=1). No email is collected, so email recovery is unavailable. Save passwords in a password manager.

Select a name and enter its password. A new account starts empty. Account settings lets you rename the account without changing its ID, or replace the password using the authenticated session without entering the current password. New password and confirmation must match; passwords are never trimmed. A password change revokes all sessions for that account. Sign in again and enable notifications on the current device.

Sessions last 14 days. MongoDB stores token digests and a password version. A separate signed installation cookie identifies the browser for push management. Both cookies are HttpOnly, SameSite Strict and Secure in production. Private operations use the server session for ownership. A stale tab cannot select a different account with a header or URL. Registration has a shared 12-attempt limit per 15-minute window. Login and password changes each have separate limits of 12 per account per window, including successes. The counters persist in MongoDB.

Closing the app or expiry of a session leaves reminders enabled. **Switch account / Log out** disables this installation only. The next account must explicitly enable it. Messages already accepted by the provider may still arrive. On shared phones clear visible alerts before handing over the device. The service worker does not cache private pages or API responses.

## Local checks

Use Node 22.13 or newer and npm. Run in the project directory.

```powershell
npm ci
npm run typecheck
npm test
npm run build
npm run test:browser
```

Tests use a disposable loopback MongoDB replica set. The first run downloads a MongoDB binary to the local cache. Push sends are mocked. The browser check requires installed Google Chrome and free loopback port 31872. It exercises the production build, using a temporary environment file and a separate disposable replica set to check the migration CLI. No Atlas access is required. For interactive development use a separate development database, set APP_ORIGIN to http://localhost:3000, initialize that database with the steps below and run `npm run dev`. Do not point a development or preview server at production.

## Environment

Keep .env.local, Atlas credentials, backups and .vercel out of Git. Use .env.example for variable names. Never paste secrets into commands, issue reports, screenshots or logs.

| Variable | Use |
| --- | --- |
| MONGODB_URI, MONGODB_DB_NAME | Existing Atlas URI and exact database name. Transactions and index creation must be supported. Keep database permissions scoped to this app. |
| MONGODB_USERNAME, MONGODB_PASSWORD | Only for a URI with credential placeholders. Complete URIs stay intact. |
| AUTH_SECRET | Keep a strong server secret of at least 32 characters. Changing it invalidates cookies. |
| APP_ORIGIN | Exact origin for each environment, including scheme and any port, with no path or trailing slash. Use HTTPS in production. |
| NEXT_PUBLIC_VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY | Preserve the existing matched pair. The public key must be present at build time. Never rotate the pair during this upgrade. |
| VAPID_SUBJECT | A valid owner-controlled mailto: address or HTTPS contact URL. Blank values prevent sending. |
| CRON_SECRET | Keep the existing private Vercel bearer secret. |
| APP_PASSWORD | Migration only. Provide the exact old password in ignored .env.local. It is never used for normal authentication. |

There are no new required production variables. Do not run setup to generate replacement credentials for an existing installation. Keep the original quoting and escaped dollar signs in .env.local. The migration uses Next's environment loader. Avoid shell overrides or other higher-priority env files. Supply MONGODB_URI, MONGODB_DB_NAME and APP_PASSWORD in .env.local itself.

## Maintenance window and production upgrade

1. Review the diff and test locally. Check `git check-ignore .env.local atlas-credentials.env .vercel/` and `git ls-files -- .env.local atlas-credentials.env`. The latter should print nothing. Commit the reviewed source, tests, package lock and documentation to a feature branch, push to GitHub and open a PR. Keep the production branch unchanged until cutover. Give Vercel previews isolated database credentials and their own origin, or disable previews. Rehearse migration on a secured backup copy with outbound push and cron disabled.
2. Schedule downtime away from 03:30 UTC. Block public traffic, including alternate deployment URLs, and pause the old cron and any manual jobs. Drain requests and stop local writers. Prevent every old deployment from reading or writing the migrated database. For example, revoke its dedicated Atlas principal after draining and give only the new runtime and migration operator scoped access. A domain switch alone leaves old deployment URLs reachable. Never run the single-owner app against migrated data.
3. Take a consistent Atlas snapshot or encrypted database backup while writes are stopped. Verify it can be restored to an isolated database. Record counts for subscriptions, pushSubscriptions and reminderDeliveries. Include appState and indexes. Keep the backup outside the repository. Confirm the target cluster, exact database name, existing password and owner display name privately. **Do not continue if an expected populated database appears empty.**
4. From the reviewed project directory on a trusted machine run the following, replacing the example display name consistently. Do not pass a password on the command line.

```powershell
Set-Location 'E:\App\alert app'
npm run migrate -- --dry-run --owner "Original Owner"
```

Compare the reported counts with the backup. Investigate unexpected ineligible devices, existing ownership, duplicate device IDs or endpoints, indexing conflicts or unexpected existing user/session data before proceeding. Dry-run reads only. It does not attempt index creation or prove write permissions.

```powershell
npm run migrate -- --apply --owner "Original Owner"
npm run migrate -- --dry-run --owner "Original Owner"
```

Apply creates indexes first. A transaction creates the named owner, assigns unowned records in place and inserts the accounts-v1 marker with one occupied slot. It preserves all subscription and delivery IDs, claims, attempts, renewal dates, device IDs and the original unique occurrence index. Invalid or expired registrations remain stored and disabled. No default subscriptions are inserted. A completed migration reports **already migrated** on repeat and never rewrites the owner. Before completion, registration, account access and cron fail closed. If apply fails, keep traffic blocked, inspect counts and indexes, fix the cause and retry the same command. Indexes may already exist after a failed transaction.

5. With access still restricted, confirm Vercel Production variables and the existing build-time public key. Merge the reviewed PR to the connected production branch or promote a build created with the production environment. Wait for a successful production build. Verify the protected deployment on its configured origin, confirm the owner can unlock it, and compare records and delivery history to the backup. Legacy cookies must fail. Do not run cron manually unless you intend to send real reminders.
6. Reopen traffic only to the new deployment and resume the single protected Vercel cron. Leave all old builds disconnected from the database. After owner sign-in, reconciliation and the rollback window, retire APP_PASSWORD from Vercel and ignored local files and redeploy to remove it from the runtime. Keep the user's login password in their password manager. The stored hash is sufficient. The CLI needs the old env value for the checks above, so finish them first.
7. If rollback is necessary, stop all writes and cron first. Prefer correcting the new application. To return to the single-owner release, restore the verified pre-migration backup into a separate database, reconcile any later changes and accepted deliveries, and connect only the matching old version. Never expose new accounts to the old release or blindly resend reminders.

## Reminders and phone verification

The protected GET /api/cron/reminders route uses CRON_SECRET in the Authorization bearer header. The Vercel schedule remains `30 3 * * *` (09:00 Asia/Colombo). Calendar logic includes monthly day clamping, configured lead time and catch-up before renewal. Each active registration has its own delivery claim. The scheduler retries eligible transient or abandoned claims up to three attempts. A provider 404 or 410 deactivates that exact registration. The account preview is read-only. Global run totals stay out of dashboards.

- [ ] Sign in as A and check every original reminder, including custom cards, dates, pauses and history. Check a previously delivered occurrence stays deduplicated. In a separate browser create B. Confirm only names and selection IDs are public and B starts empty.
- [ ] Add different reminders to A and B. Edit, pause, resume and confirm deletion of a temporary item. Check previews and histories stay separate. Verify duplicate names with different capitalization fail. Rename B, refresh the list and confirm B retains its items.
- [ ] Open B on two browsers. Confirm there is no current-password field. Reject four-character passwords and mismatched confirmation; accept five-character passwords. Change the password, verify both sessions expire, then check the old password fails and the new one succeeds.
- [ ] Install from Safari on an iPhone Home Screen and from Chrome on Android over HTTPS. Sign in and enable notifications independently. On each device send a test, check the visible result, physical notification and tap behavior. Provider acceptance alone does not confirm delivery. Check OS permissions and Focus settings if alerts are delayed.
- [ ] With A on two devices, switch one to B. Verify B cannot send a test until explicitly enabled, A's other phone stays active, and the shared device receives only B's future reminders. Close both apps. Before the daily run set distinct test reminders due within their lead windows. Compare each physical alert with its own history and the protected cron result. Remove test reminders afterward. Test accounts occupy real slots, so use intended users in production or run this checklist in staging.

## Multiple reminders

Each subscription stores exactly one `reminderMode` (`days_before` or `month_dates`) and a sorted `reminderValues` array. Add and Edit use the same form. Switching type resets the visible rows; the inactive type has no saved values. Both browser and server reject missing values, duplicates, decimals and invalid ranges, including when reminders are paused. Days-before values are 1–28; monthly alert dates are 1–31.

Days before renewal subtracts calendar days from every clamped monthly renewal. Renewal day 15 with `[7, 3, 1]` schedules the 8th, 12th and 14th. Alerts can belong to a renewal in the next month or year, even when another renewal occurs sooner. Alert date `[5, 10, 13]` independently schedules those dates every month, before, on or after renewal. Missing days clamp to the last day of the month, so `[29, 30, 31]` produces one February alert. Fixed-date notifications show the scheduled date and the next renewal on or after the delivery day. Dashboard and cron both use `lib/dates.ts` and Asia/Colombo calendar dates.

A newly created, changed or resumed schedule becomes active on the following Colombo calendar day. Changing mode, values or renewal day resets `reminderActiveFrom`; a name-only edit or normalized reordering does not. Pausing disables delivery immediately. This intentionally avoids immediate historical replay, including alerts earlier on the day of an edit. Successful delivery history remains intact. Next scheduled reminder is the earliest applicable calendar alert on or after today, including today's scheduled date.

Catch-up includes today and the preceding six Colombo dates (seven calendar days total). Days-before alerts are eligible only while their renewal is still in the future, preserving the prior expiry rule. Fixed-date alerts can catch up after that month's renewal. Older alerts are outside the window and are not replayed. For each subscription and device, a MongoDB transaction leases the latest eligible unhandled date and records other pending dates as `coalesced`, with `handledBy` identifying that notification. At most one notification is attempted per subscription/device per run. Accepted or coalesced dates cannot suppress future dates. Transient/configuration failures and abandoned 90-second leases retain the three-attempt cap and five-minute retry delay; 404/410 deactivates only the addressed endpoint. The existing daily Vercel cron remains `30 3 * * *` (09:00 Colombo).

The `reminderDeliveriesV2` ledger uses a unique `_id` derived from account, subscription, device and scheduled Colombo date. Rules that resolve to the same date share one identity. Array positions, mode and renewal are not part of the identity, so reordering or changing configuration cannot invalidate an accepted date. Concurrent runs claim/coalesce dates in one transaction. As with the existing Web Push sender, a process crash after provider acceptance but before MongoDB acknowledgement leaves an ambiguous leased attempt; Web Push has no transactional exactly-once acknowledgement. Stable notification tags also identify the subscription and scheduled date.

## Reminder upgrade (explicit operation; never build/startup)

Existing accounts, authentication, devices, VAPID keys, PWA assets, cron authentication and cron configuration are preserved. This upgrade needs no new production environment variables. The account migration described above is only needed if `accounts-v1` has not already completed. For an installation already using accounts, use only the following reminder migration.

1. Review the code and run the checks below. Rehearse against an isolated copy with outbound push disabled. Before applying to production, pause cron and manual runs, stop old writers, drain in-flight requests and take a restorable database backup. Keep old deployments disconnected during cutover. New reminder writes and cron return 503 until the `reminders-v2` marker exists; read-only dashboards still support legacy `reminderDaysBefore` records.
2. On the trusted migration machine, use the existing ignored `.env.local` with the intended database URI and name. The CLI rejects conflicting inherited settings and never prints secrets. It does not require the old `APP_PASSWORD`.

```powershell
npm run migrate:reminders -- --dry-run
# Review subscription, imported-delivery and preserved-history counts against the backup.
npm run migrate:reminders -- --apply
npm run migrate:reminders -- --dry-run
```

3. Dry-run only reads. Apply creates one account/history lookup index on the new ledger, then atomically imports legacy delivery states, normalizes subscriptions and writes the marker. It never deletes or rewrites the original `reminderDeliveries` collection or its unique renewal index. Original delivery IDs remain as `sourceLegacyId` in imported records. Accepted legacy occurrences reserve their scheduled date using the subscription's existing single offset. Delivery status, attempts, retry metadata, subscription IDs, ownership and timestamps are preserved. Deleted subscriptions retain their original history. Legacy activation begins at its last update/creation Colombo date; if neither timestamp exists, it begins on migration day. No subscriptions are seeded. Invalid data or ownership mismatch aborts the operation. Repeats report `already migrated`. After a failed transaction, only the harmless lookup index may already exist; resolve the cause and retry.
4. Verify the new deployment and preserved histories before resuming the same daily cron. A failed migration keeps cron and reminder mutations closed. Rollback requires stopped writers and reconciliation of accepted V2 dates; an old release does not understand the new configuration or ledger. Do not simply reconnect old code and resend.

## Checking both modes

Run `npm run typecheck`, `npm test`, `npm run build`, then `npm run test:browser`. Automated checks use disposable loopback MongoDB replica sets, fake account/device data and mocked push. The mobile browser check uses the production build and verifies Add/Edit, both modes, row controls, missing/duplicate/decimal/range validation, actual submitted payloads after switching modes, and layout at 375 px. It also rehearses both migration CLIs on disposable data. It does not send a real push or access Atlas.

For interactive checks, use a separate development/staging database and the explicit migrations. In Add subscription, set renewal day 15 and days-before values 7, 3 and 1; check the summary and next date. Edit the same item, choose Alert date and enter 5, 10 and 13; confirm only those monthly dates remain. Switch back, verify one default row, try an empty or duplicate row, remove extra rows and test Cancel. In February, try dates 29, 30 and 31 and check one last-day alert. New configurations start tomorrow, as the form explains.

Use the dashboard's read-only reminder preview to inspect today's eligible devices for the signed-in account; recently saved schedules intentionally have no historical catches. For repeatable scheduler checks without waiting, `tests/scheduler.test.ts` injects a clock into `scheduler` and mocks delivery, including the 8th/12th/14th, fixed dates, retries, concurrent runs, settings edits and an outage catch-up. Do not run the protected live cron as a read-only test: it sends real pushes. Production migration/cutover, the actual Vercel invocation, and physical iPhone/Android notifications and taps remain manual checks after deployment. Provider acceptance alone does not establish physical delivery.

## Private Details

Signed-in accounts can open **Private Details** beside Subscriptions, with no additional login. Add, view, edit, delete, and search entries by title or username. Titles are required, along with at least one detail field. Passwords retain their exact content, including spaces. The existing account password policy and account settings are unchanged.

### Explicit key setup and Vercel configuration

From the project directory, run:

```powershell
npm run setup:private-details
```

This explicit command generates a cryptographically random key only when no key is configured, appends it to ignored `.env.local`, preserves all existing settings, and prints confirmation without the key. Invalid or conflicting existing keys stop setup. The application, build, and deployment never generate a replacement. The generic `npm run setup` does not generate this key.

`PRIVATE_DETAILS_ENCRYPTION_KEY` is a **server-only secret containing canonical standard Base64 encoding of exactly 32 random bytes** (44 characters, ending in `=`). It is independent of AUTH_SECRET, CRON_SECRET, VAPID, database credentials, and account passwords. Do not use a NEXT_PUBLIC_ prefix.

Privately open `.env.local` in your trusted editor, locate `PRIVATE_DETAILS_ENCRYPTION_KEY`, and copy its value without surrounding quotes. Do not paste the file or key into chat, terminals, screenshots, tickets, or source control. In the intended Vercel project's **Settings → Environment Variables**, add that exact name and value for **Production** and choose type **Secret** (older dashboards call this **Sensitive**). Preserve it across deployments. See [Vercel Config and Secret types](https://vercel.com/changelog/environment-variables-now-use-config-and-secret-types). After reviewing and pushing this code yourself, redeploy to apply the environment variable. This task does not deploy, configure Vercel, or change production data. Development/preview environments must use isolated databases and their own compatible keys; never connect an untrusted preview deployment to production data. Missing or malformed keys disable only Private Details, with a configuration error; Subscriptions remains available.

### Storage, limits, and privacy

Node.js AES-256-GCM encrypts the complete validated content JSON (title, username, password, notes) before MongoDB storage. Every create/edit uses a fresh random 12-byte IV and stores a 16-byte authentication tag. Additional authenticated data binds the payload to `privateDetails`, owner ID, record ID, encryption/schema version `1`, and key identifier `primary-v1`. Ownership is checked before decryption. Unsupported versions/key IDs, incorrect keys, and failed tag verification fail closed, including edits/deletes of unreadable records. Login passwords continue using the existing scrypt hashes.

The new `privateDetails` collection stores only `_id`, `userId`, `encryptionVersion`, `keyId`, `iv`, `authTag`, `ciphertext`, `createdAt`, and `updatedAt`. A `userId/updatedAt` index is created lazily on first use. `privateDetailsLimits` stores only owner ID and an atomic entry counter to enforce **100 entries per account**, including concurrent creates from different sessions. No existing migration, account, subscription, scheduling, or push configuration needs changing.

The authenticated POST `/api/private-details` endpoint accepts strict bodies with `operation` (`list`, `view`, `create`, `edit`, `delete`), a record `id` where needed, and `content` for writes. List takes `search` in the JSON body, never the URL. It decrypts at most 100 owner-scoped records in server memory, searches only title/username, and returns only `{id,title,username}` summaries. Passwords/notes are fetched only when opening a record; they are excluded from list responses. No plaintext search index or deterministic field hashes exist. Limits: title 160, username 320, password 2048, notes 8000 UTF-16 code units; request bodies are streamed with a 64 KiB cap. User-provided account IDs cannot select an owner. Existing verified sessions, stale-tab account checks, transaction/session-revocation checks, same-origin validation, and no-store API responses apply.

The UI keeps decrypted content only in transient component memory. It aborts/ignores superseded requests and clears details on logout, account change, authentication failure, settings navigation, backgrounding, and tab navigation. Passwords start masked and hide after 20 seconds; backgrounding clears the open form. The service worker remains network-only with no fetch handler or response cache, and details never enter localStorage, sessionStorage, IndexedDB, analytics, or notifications. Copy feedback contains no secret values. Clipboard failures are handled; the application does not erase or promise to erase the system clipboard. Notes render as plain text.

### Backups and future rotation

**Losing the key makes existing encrypted entries unreadable.** Back up the key separately from database backups using a trusted password/secret manager and restricted access. A restorable database backup requires its corresponding key; test recovery only in an isolated trusted environment. Local and production environments accessing the same encrypted database need compatible keys. Do not regenerate a key to repair an error or assume an old deployment can read a new key's records.

Future rotation must be an explicit, reviewed migration with a backup/restore rehearsal: retain old and new keys privately, add a server-side key-ID registry, decrypt each owner/record-bound envelope with its recorded old key/version, then re-encrypt with the new key ID and a fresh IV/AAD. Verify counts and successful reads before retiring old keys. Preserve old keys for retained backups. No rotation, destructive overwrite, or automatic migration is implemented here.

Application-level encryption protects against database-only exposure. A compromised application server or authenticated account may still expose content. This feature is not end-to-end encrypted and has not received an independent cryptographic audit.

### Verification and two-account review

Run `npm test`, `npm run typecheck`, `npm run build`, then `npm run test:browser`. Tests use disposable loopback MongoDB replica sets and fake credentials/keys; browser checks run the production build against a disposable database. They do not modify live family records, secrets, or Atlas data.

- In an isolated test environment, sign into account A. Add Unicode text, multiline notes, and a password with leading/trailing spaces. Search title/username, open, reveal/hide/copy, edit, cancel deletion, then confirm deletion of a disposable entry. Check narrow phone and desktop layouts.
- With a second account B, verify A's entries and searches are absent. Requests using A's record ID must return the same 404 as a nonexistent record; changing account headers or supplying `userId` must fail. The public account chooser must show no detail data or counts.
- Reveal/open an A entry, background the page, navigate to Subscriptions, log out, switch to B, and return using browser Back. No A content should remain. Repeat with a delayed A response in flight and with an expired/revoked session. Verify password changes still revoke sessions and clear open details.
- Inspect only disposable database documents to confirm no plaintext fields, a fresh IV after edits, and the owner index. Test missing/malformed configuration, a wrong key, and modified ciphertext against disposable copies; errors must stay sanitized while Subscriptions continues working.
- Verify real iPhone/Android PWA background/resume, device clipboard permission behavior, and existing notification delivery separately. Automated tests do not establish real-device push delivery or independently audit cryptographic security.
