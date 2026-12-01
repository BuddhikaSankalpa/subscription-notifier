# Subscription Alert

A private, single-owner dashboard for monthly renewal dates. Add a subscription once, choose how many calendar days ahead to be reminded, and register each device that should receive Web Push. Dates come from your entries. The app has no access to your billing accounts.

| Initial subscription | Renewal day | Reminder day |
| --- | ---: | ---: |
| Gemini Pro | 9 | 7 |
| ChatGPT | 15 | 13 |
| Apple TV | 19 | 17 |

## Run locally

Use Node.js 24 LTS with npm. You also need the existing Atlas connection details, an Atlas database user, and network access from your computer to that cluster. Run these commands in the folder containing `package.json`.

```powershell
npm ci
npm run setup
```

Open `.env.local` in your local text editor. Setup reads the credential file as dotenv data, imports supported settings and fills missing secrets. Keep the same VAPID pair across setup runs, rebuilds and deployments. An incomplete pair needs repair from your saved keys. Retrieve the generated owner password and production settings here privately.

1. Confirm the database name and connection string. Use the intended application database so setup creates indexes and records in the correct place.
2. Set `VAPID_SUBJECT` to a valid contact you control, either a `mailto:` address or an HTTPS contact URL. A placeholder needs replacement before sending push.
3. For local development set `APP_ORIGIN` to `http://localhost:3000`. Use exactly this address to open the app.
4. Initialize the database, start Next.js, then sign in with `APP_PASSWORD`.

```powershell
npm run seed
npm run dev
```

The seed creates the three defaults once. Running it again preserves edits and deletions.

| Command | Purpose |
| --- | --- |
| `npm run setup` | Import local environment settings and generate missing keys and secrets |
| `npm run seed` | Initialize the application collections, indexes and defaults |
| `npm run dev` | Run the local development server |
| `npm test` | Run automated checks using mocked push delivery |
| `npm run typecheck` | Check TypeScript |
| `npm run build` | Create a production build |
| `npm start` | Serve that build |

## Environment

Runtime environment settings take precedence over local files. Keep actual values out of Git and use the project's placeholder-only `.env.example` for the list of names.

| Variable | Purpose |
| --- | --- |
| `MONGODB_URI` | Atlas driver connection string. A complete URI can already include encoded credentials. |
| `MONGODB_DB_NAME` | Explicit application database. The fallback is `alert_app`. |
| `MONGODB_USERNAME`, `MONGODB_PASSWORD` | Raw credentials for a template URI with `<username>` / `<password>` or `<db_username>` / `<db_password>` placeholders. The driver setup percent-encodes each substituted value. Omit for a complete URI. |
| `NEXT_PUBLIC_VAPID_PUBLIC_KEY` | Public key used by browsers when subscribing. Supply it at build time. |
| `VAPID_PRIVATE_KEY` | Server's matching push signing key. Keep it secret and back it up together with its public key. |
| `VAPID_SUBJECT` | Owner-controlled contact URI for push providers. |
| `CRON_SECRET` | Independent bearer credential used by Vercel Cron. |
| `AUTH_SECRET` | Signs expiring owner sessions. Rotating this value invalidates existing sessions. |
| `APP_PASSWORD` | Password for the single owner. |
| `APP_ORIGIN` | Exact scheme, host and optional port for the dashboard. Use the final HTTPS origin in production. |

## Reminder behavior

All calendar dates follow Asia/Colombo. Choose a lead of 1–28 calendar days. Renewal days 29–31 move to the last valid day of a shorter month. A two-day lead on January 1 produces a reminder date of December 30. The scheduler checks the local calendar day regardless of its invocation minute.

An enabled subscription remains eligible after its planned reminder date while its renewal is still upcoming. This includes subscriptions created late and devices registered during the catch-up window. A missed run can therefore catch up on a subsequent invocation. The renewal date itself closes that occurrence’s window. The dashboard still identifies a renewal occurring today.

Each device has a separate delivery record for each subscription and renewal occurrence. A database claim prevents ordinary duplicate sends during overlapping runs. A claim expires after 90 seconds. A later invocation can reclaim a transient failure after five minutes, up to three attempts per occurrence and device, while the renewal is still upcoming. A crash after a provider accepts a push and before MongoDB records the result can cause a duplicate on recovery. Recent history records the provider's response. Device settings, network conditions and the push service determine when a notification actually appears.

## GitHub and Vercel deployment checklist

- [ ] In Atlas, grant the application's database user `readWrite` on the intended database. It needs to create collections and indexes and read and update their records. Add your local development IP to the cluster's network access list. [Atlas network access](https://www.mongodb.com/docs/atlas/security/ip-access-list/)
- [ ] Configure a network policy that also admits **Vercel function egress**. With Vercel Static IPs, allowlist the assigned addresses for the function region. Default Vercel egress is dynamic. On Hobby, an Atlas public access-list entry of `0.0.0.0/0` permits connections from any IPv4 address, so use it only if that exposure is acceptable, with TLS and a strong, narrowly scoped database credential. [Vercel Static IPs](https://vercel.com/docs/networking/static-ips)
- [ ] Run tests, typecheck and build. When you prepare the Git repository yourself, verify the exclusions before committing. The first command below should list the ignored names. The second should produce no paths. Include the lockfile, public assets, `vercel.json` and `.env.example` in the repository.
- [ ] Push the project to your GitHub repository. In Vercel, choose **Add New → Project**, import it, select the Next.js preset, and select the folder containing `package.json` as the root.
- [ ] In **Settings → Environment Variables**, enter the Production settings from your local editor. Set `APP_ORIGIN` to the stable production HTTPS origin and `VAPID_SUBJECT` to the real contact. Keep production secrets scoped to Production. Supply the same VAPID key pair in every production build. [Vercel environment variables](https://vercel.com/docs/environment-variables)
- [ ] Deploy. If the final domain became known after the first build, update `APP_ORIGIN` and redeploy. Changes to environment variables take effect with a new deployment.
- [ ] Sign in at the production origin. Open the authenticated dry run at `/api/diagnostic` to inspect current eligibility without sending. Check the three defaults or any edits you already made locally if both installations use the same application database.
- [ ] Under **Schedules → Cron Jobs** verify `GET /api/cron/reminders` and `30 3 * * *`. This targets 03:30 UTC, or 09:00 in Sri Lanka. Hobby runs this schedule once daily with hour-level precision. Vercel sends the production deployment's `CRON_SECRET` in the Authorization bearer header. Never put it in the URL. [Timing limits](https://vercel.com/docs/cron-jobs/usage-and-pricing) · [Cron authorization and logs](https://vercel.com/docs/cron-jobs/manage-cron-jobs)
- [ ] After the first scheduled run, select **View Logs** for that cron job. Check the response status, then compare the dashboard's last scheduler check and recent delivery history. Vercel does not automatically retry a failed invocation. Manually running the cron from Vercel can send real due reminders.

```powershell
git check-ignore atlas-credentials.env .env .env.local .vercel/
git ls-files -- atlas-credentials.env .env .env.local
```

## Install and test on iPhone

1. On iOS 16.4 or later, open the production HTTPS URL in Safari. Tap **Share → Add to Home Screen → Add**. If offered, keep **Open as Web App** enabled.
2. Launch from the new Home Screen icon, sign in, and tap **Enable notifications**. Tap **Allow** at the system prompt. Repeat registration on every device you want to notify. [WebKit's Home Screen Web Push guide](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/)
3. Use the test notification control to check the current device. Confirm the notification arrives, then tap it to return to the app. An accepted response means the provider accepted the message.
4. To test scheduled delivery with the app closed, before the next daily check create a temporary subscription whose renewal is two days after the check date. Choose a two-day lead, leave reminders enabled, and close the app. After the scheduled run, check the phone and compare its Notification Center with the scheduler result and history. Delete the temporary subscription afterward.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Login rejected or temporarily limited | Confirm the password from the active environment, use the exact configured origin, and wait for the login throttle window after repeated attempts. A changed signing secret requires a fresh login. |
| Database unavailable | Verify the Atlas cluster is running, the URI is complete, the selected database matches the user's role, and the connecting IP is allowed. Check DNS and outbound network access from the failing environment. |
| Push permission unavailable | Open the installed Home Screen app on a supported iPhone over HTTPS. Localhost on the computer and the phone's production origin are separate installations. |
| Permission denied | Open iPhone Settings → Notifications → Subscription Alert and enable notifications. Reopen the installed app and enable notifications again. Check Focus and Scheduled Summary if delivery appears delayed. |
| Device registration expired | The app deactivates a device after a push provider returns HTTP 404 or 410. Open the installed app and disable then enable notifications to register again. Verify the deployed VAPID pair and contact if the provider rejects messages across devices. |
| Cron returns 401 | Verify `CRON_SECRET` is configured in the current Production deployment and redeploy after edits. Opening the route in a browser supplies no bearer header. |
| A run succeeds without a notification | Check enabled state, Colombo dates, active device registration and delivery history. Use the authenticated dry run to inspect eligibility. A successful daily check can have zero due reminders. |

