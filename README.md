# Gym Manager

End-to-end gym software in one small app: **member management + monthly dues + automatic payment reminders**, and a **supplement / goodies store** (whey, creatine, accessories) with stock, purchases, sales and profit.

- **Hosting:** **Netlify** (free): static pages plus one `/api` function and an hourly reminder job. See **[DEPLOY-NETLIFY.md](DEPLOY-NETLIFY.md)**.
- **Data:** everything is stored in **MongoDB Atlas**. There is no database file anywhere. On each request the data is loaded into a temporary in-memory SQL engine (sql.js) so the billing queries stay simple, then saved back to MongoDB if it changed.
- **Public website:** `/` is the gym's marketing page (offers, fees, rules, hours, location, Instagram, WhatsApp inquiry). It is static: edit the text in `public/index.html` (fees, hours, phone, the rules list, and Instagram post embeds in `.insta-embeds`).
- **Admin app:** `/admin/` is the login and management app. Plain HTML, CSS and JavaScript modules, installable (Add to Home Screen on iPhone).
- **Backend:** Node.js 22.13 or newer.

## Run it on your computer

It uses the same MongoDB as the hosted site (or a separate database, set with `MONGODB_DB`).

```bash
npm install
cp .env.example .env     # then put your MONGODB_URI in .env (.env is git-ignored)
npm run seed             # optional: demo members, payments, products. Prints a random owner password once
npm start                # http://127.0.0.1:3000
```

Without seeding, the first visit shows a "create owner account" screen (password of at least 10 characters). `PORT` and `HOST` (default `127.0.0.1`) are optional environment variables. Locally, the app also checks for due reminders every 10 minutes while it's running.

Tests (need no database): `npm test`

## What it does

### Members
- Register members with contact details, emergency contact, plan and monthly fee. You can also collect the admission or first-month payment at sign-up.
- Statuses: active, paused or left. Paused and left members stop being billed. A member who resumes isn't back-billed for the paused months; billing restarts from the month they resume.
- Open a member to **Pause**, **Mark as left**, **Resume** or **Delete**. Paused and left members get no due alerts. A left member (or a deleted one) can sign up again with the join form; a paused member can't, because the admin resumes them.
- **Delete member** permanently erases the member with their payments, charges, check-ins, messages and sign-up form (after a warning). Store sales stay in the store books but are no longer linked to the member.
- Search and filter by status or payment state. Each member has a detail view with pending months, payments, visits, store purchases and messages.
- Check-in desk: search by name, phone or ID. Members who owe money are flagged on the spot.

### Monthly payments and delays
- A fee is created automatically for every member for every month.
- **Payments are applied to the oldest unpaid month first.** This handles partial payments, paying several months at once, and paying in advance.
- The **Payments & dues** page shows who owes what, for which months, and how many days late. It also has a 6-month paid/due grid and CSV exports.
- Any single month can be discounted or waived. Payments can be voided, and the dues recalculate.

### Reminders
- **One by one:** on **Payments & dues**, the **Message** button next to a member opens a pop-up with their reminder, pre-filled:

  ```
  Hi Amit Verma, this is a friendly reminder from Iron Paradise Fitness.
  Your membership payment is pending for:
  • Sep 2026: ₹1,000
  • Oct 2026: ₹1,000
  Total due: ₹2,000
  Pay via UPI: gym@upi
  ```

  Edit the text if you like, then tap **Send on WhatsApp** or **Send as SMS**. The chat opens with the text ready, so you only press Send there. No account is needed, and the message is logged as sent. The dues table shows when each member was last sent a reminder, and above it the latest reminder to anyone. The template (`{name} {gym} {months} {total} {count} {upi}`) is editable in Settings.
- **Calendar alarm:** a web app on iPhone can't show scheduled notifications, so Settings has **Add monthly reminder to Calendar** (a repeating event with an alarm). When it rings, open Payments & dues and tap Message next to each member who owes.
- **New sign-ups:** the owner gets a free push notification on their phone (see `NTFY_TOPIC` below). After you approve a sign-up, a welcome message ("you have successfully registered… see you at the gym") pops up with **Send on WhatsApp** and **Send as SMS** buttons.
- The old background job that queued reminders on the 10th has no screen any more. Keep **Send reminders every month** switched off in Settings.

### Supplement and goodies store
- Inventory covers protein, creatine, pre-workout, BCAA, gainers, accessories, apparel and drinks. Each product has cost and selling price, margin, unit, reorder level and expiry date.
- **Buy stock** records supplier purchases. The cost per unit is a weighted average, so profit stays accurate when buy prices change.
- **Sell** is a point-of-sale screen. Sales can be to a member or a walk-in, with a discount and a payment method. It blocks overselling and the sale of expired stock. Voiding a sale puts the items back in stock.
- Stock adjustments (damaged, expired, lost, count correction) are logged.
- Reports cover monthly sales vs profit, best sellers, sales by category, and the value of stock on hand. Low-stock and expiring items show on the dashboard.

## Security notes
- Passwords are hashed with scrypt. Sessions use HttpOnly, SameSite=Strict cookies and server-side tokens that are stored hashed.
- Login attempts are rate limited per IP. A custom-header check blocks CSRF.
- Hosted mode: first-run account creation requires a `SETUP_KEY`, secrets live only in Netlify environment variables, and cookies are `Secure`.
- A strict Content-Security-Policy is set, and all UI text is inserted as text (no `innerHTML`).
- All SQL is parameterized. Inputs are validated on the server. CSV exports neutralize spreadsheet formulas.
- The server listens on `127.0.0.1` only by default.

## Layout
```
server/   index.js (local run), app.js (router, auth, static), dues.js (billing engine),
          messaging.js (reminders), push.js (owner notifications), routes/, schema.js, snapshot.js, ics.js, seed.js
cloud/    sql.js in-memory database, MongoDB snapshot store, request pipeline, DB-backed login limiter
netlify/  functions/api.mjs (all /api/*), functions/reminders.mjs (hourly job)
public/   index.html (public website), site/ (its CSS, JS, photos, fonts),
          admin/index.html (admin app shell), manifest.webmanifest, icons/, css/app.css, js/ (admin app: shell, ui toolkit, pages/)
test/     core.test.js, cloud.test.js
```
