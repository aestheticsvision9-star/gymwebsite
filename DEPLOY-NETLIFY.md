# Host Gym Manager on Netlify (free) with MongoDB Atlas

You get a private web address such as `https://my-gym.netlify.app`. Open it in any browser, or on an iPhone add it to the home screen. Your data lives in MongoDB Atlas, so redeploying the site never loses anything.

```
iPhone / browser ──HTTPS──▶ Netlify (static pages + /api function) ──▶ MongoDB Atlas (free M0)
                            an hourly job queues the monthly reminders
```

Every request loads your data from Atlas, runs the same app code as the local version, and saves back only if something changed. Concurrent requests are protected by a revision number, so one can't overwrite another. Atlas also keeps the latest snapshot of each day for 35 days (collection `history`).

This is a one-owner tool. The data is stored as one document (limit 16 MB, which is many thousands of members).

## 1. Put the code on GitHub

```bash
cd gym-manager
git init && git add . && git commit -m "Gym Manager"
# create an empty PRIVATE repo on github.com, then:
git remote add origin https://github.com/<you>/gym-manager.git
git push -u origin main
```

`.gitignore` already excludes `node_modules/`, `.env` and `data/`. Never commit passwords or connection strings.

## 2. Create the database (MongoDB Atlas)

1. Sign up at https://www.mongodb.com/cloud/atlas and create a **free M0** cluster. Pick the region closest to you (for India, Mumbai).
2. **Database Access → Add user.** Name it e.g. `gym-app`, give it a long random password, and set the role to *Only read and write to a specific database* → `gym_manager`. Don't use an admin user.
3. **Network Access → Add IP address → Allow access from anywhere (`0.0.0.0/0`).** Netlify functions have no fixed IP, so this is required. Your protection is the long database password and TLS (Atlas enforces it).
4. **Connect → Drivers** and copy the connection string. It looks like `mongodb+srv://gym-app:<password>@cluster0.xxxxx.mongodb.net/`. Put your real password in place of `<password>`. If it has special characters, URL-encode them.

## 3. Create the Netlify site

1. At https://app.netlify.com choose **Add new site → Import an existing project → GitHub** and pick the repo.
2. Leave the build command empty. `netlify.toml` already sets the publish folder (`public`), the functions folder and the Node version.
3. Open *Site configuration → Environment variables* and add:

   | Variable | Value |
   |---|---|
   | `MONGODB_URI` | the connection string from step 2 |
   | `SETUP_KEY` | a random phrase of **12+ characters**. You type it once when creating your owner account. Without it, nobody can create an account |
   | `APP_TIMEZONE` | optional, default `Asia/Kolkata` |
   | `MONGODB_DB` | optional, default `gym_manager` |
   | `NTFY_TOPIC` | optional, a free phone notification for every new sign-up (see "Sign-up notifications" below) |

   Mark `MONGODB_URI`, `SETUP_KEY` and `NTFY_TOPIC` as **secret** values. Then **Deploys → Trigger deploy**.
4. Open `https://<your-site>/admin/`. You'll see "Create owner account". Enter the setup key, gym name, username and a password of 10+ characters. After this, the setup key is useless; anyone else is refused.

## 4. Put it on the iPhone

1. Open `https://<your-site>/admin/` in **Safari**, then **Share → Add to Home Screen**.
2. Open the app from the home-screen icon and sign in. Safari and the home-screen app keep separate logins, so always use the icon.

## 5. The monthly reminder (what iOS allows)

A web app on iPhone can't pop up a scheduled notification or send WhatsApp/SMS silently. So the flow is:

1. **Your phone's Calendar alerts you.** In the app go to **Settings → Add monthly reminder to Calendar**. This downloads a repeating "Send gym payment reminders" event with an alarm. If tapping it inside the home-screen app doesn't offer "Add to Calendar", open the site in Safari once, sign in, and do it there.
2. **You open Payments & dues and tap Message** next to each member who owes. A pop-up has the reminder ready; tap **Send on WhatsApp** or **Send as SMS**, then press Send in that app.

The hourly Netlify job that used to queue reminders on the 10th has no screen any more; keep **Send reminders every month** off in Settings.

The Calendar event deliberately has no link. A link from Calendar opens Safari, which has a different login than the home-screen app.

## Sign-up notifications (free)

Every new "Join Now" form sends a push notification to your phone through [ntfy](https://ntfy.sh), a free service with no account.

1. Install the **ntfy** app (App Store / Play Store) and allow notifications.
2. Make up a long random secret topic name, 16+ letters and digits. Anyone who knows the name can read the notifications, so don't share it.
3. In the app tap **+**, enter that topic name, and subscribe. Use the default server `ntfy.sh`.
4. Add `NTFY_TOPIC=<that name>` as a Netlify environment variable (locally, put it in `.env`), then redeploy / restart.

The notification says who applied, for which package and the total. It deliberately has no phone number, address or health details because it passes through the public ntfy.sh server; open the admin app → **New members** for the full form. A failed notification never blocks the sign-up.

After you approve a sign-up, a welcome message ("you have successfully registered… see you at the gym") pops up with **Send on WhatsApp** and **Send as SMS** buttons.

## Backups

- Atlas keeps the daily snapshots in `history` for 35 days (open the collection in Atlas to copy one).
- **Settings → Download backup** saves all your data as JSON (no password hashes).
- Atlas M0 has no automatic restore. Download a backup now and then.

## Troubleshooting

| Symptom | Check |
|---|---|
| "Something went wrong" on every page | Netlify → *Logs → Functions → api*. Usually `MONGODB_URI` is wrong or Atlas Network Access doesn't allow `0.0.0.0/0` |
| Setup form says "Setup is disabled" | `SETUP_KEY` is missing or shorter than 12 characters. Fix it and redeploy |
| Connection errors mentioning the Node version | The `mongodb` driver 8.x wants a recent Node 22. In `package.json` change `"mongodb": "^8.0.0"` to `"^7.0.0"`, run `npm install`, commit, push |
| Reminders aren't queued | Scheduled functions run only on the **production** deploy. Check *Logs → Functions → reminders*, and that reminders are enabled in Settings |
| "The server is busy" | Rare simultaneous saves. Retry |
| Build fails with "Secrets scanning found secrets" | A variable's value also appears in the code (for example the default timezone). `netlify.toml` already skips `APP_TIMEZONE` and `MONGODB_DB`. For any other plain setting, add its name to `SECRETS_SCAN_OMIT_KEYS`. Never commit `.env` |

## Limits worth knowing

- The Netlify free plan has monthly usage limits (check your plan's current numbers). One owner using the app, plus an hourly job, uses a very small amount.
- Login is throttled in the database: 8 failures per 15 minutes per address, and 40 in total. An attacker can briefly lock you out but can't guess the password.
- `npm start` runs the same app on your computer against the same MongoDB (copy `.env.example` to `.env` first). Nothing is stored in a local file.
