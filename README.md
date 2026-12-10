# Subscription Alert

A monthly renewal calendar for up to five accounts, including the original owner. The public list contains display names and selection IDs. Anyone who can reach it can register until the slots fill. Choose names suitable for public display.

## Accounts and privacy

Names are trimmed, limited to 1–40 characters and compared after Unicode NFKC normalization and lowercasing. New passwords must contain 10–256 characters. The migration accepts the existing owner's original password even if it predates this minimum. Change a short password in Account settings after verifying the migration. Passwords use Node's asynchronous scrypt with a random 16-byte salt and versioned parameters (N=131072, r=8, p=1). No email is collected, so email recovery is unavailable. Save passwords in a password manager.

Select a name and enter its password. A new account starts empty. Account settings lets you rename the account without changing its ID, or replace the password after verifying the current one. A password change revokes all sessions for that account. Sign in again and enable notifications on the current device.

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
- [ ] Open B on two browsers. Reject an incorrect current password and mismatched confirmation. Change the password, verify both sessions expire, then check the old password fails and the new one succeeds.
- [ ] Install from Safari on an iPhone Home Screen and from Chrome on Android over HTTPS. Sign in and enable notifications independently. On each device send a test, check the visible result, physical notification and tap behavior. Provider acceptance alone does not confirm delivery. Check OS permissions and Focus settings if alerts are delayed.
- [ ] With A on two devices, switch one to B. Verify B cannot send a test until explicitly enabled, A's other phone stays active, and the shared device receives only B's future reminders. Close both apps. Before the daily run set distinct test reminders due within their lead windows. Compare each physical alert with its own history and the protected cron result. Remove test reminders afterward. Test accounts occupy real slots, so use intended users in production or run this checklist in staging.
