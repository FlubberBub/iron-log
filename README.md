# Iron Log

A bro-split workout tracker with per-user accounts, backed by Supabase, deployable free on Netlify.

## 1. Set up Supabase (~5 min)

1. Go to [supabase.com](https://supabase.com) → New Project (free tier).
2. Once it's provisioned, open **SQL Editor** → paste the contents of `supabase/schema.sql` → Run.
   This creates the `user_settings` and `logs` tables with row-level security, so each user can only ever see their own data.
3. Go to **Project Settings → API**. Copy the **Project URL** and the **anon public** key.
4. (Optional but recommended for a real public app) Go to **Authentication → Providers → Email** and decide whether to require email confirmation. It's on by default — fine for real use, just means new users need to click a confirmation link before they can sign in.

## 2. Configure the project locally

```bash
cp .env.example .env
```

Edit `.env` and paste in your Project URL and anon key:

```
VITE_SUPABASE_URL=https://your-project-ref.supabase.co
VITE_SUPABASE_ANON_KEY=your-anon-public-key
```

Then:

```bash
npm install
npm run dev
```

Open the local URL it prints, sign up with an email/password, and confirm the tracker loads and saves.

## 3. Deploy to Netlify (free)

**Option A — drag and drop (fastest):**
```bash
npm run build
```
Go to [app.netlify.com/drop](https://app.netlify.com/drop) and drag the generated `dist` folder in. Done — you'll get a live URL immediately.

**Option B — connect to GitHub (better for updates):**
1. Push this project to a new GitHub repo.
2. In Netlify: **Add new site → Import an existing project** → pick the repo.
3. Build command: `npm run build` — Publish directory: `dist` (already set in `netlify.toml`).
4. Under **Site settings → Environment variables**, add `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` (same values as your `.env`).
5. Deploy. Every future `git push` auto-deploys.

## 4. Inviting others

Anyone who visits your Netlify URL can sign up and gets their own private log — schedule, exercises, sets, PRs, and streak, isolated by Supabase's row-level security. Their actual sets/weights stay private.

## 5. The leaderboard

At sign-up, each person picks a display name. A "Leaderboard" tab shows everyone ranked by **sessions completed this week**, with weekly volume shown underneath each name for bragging-rights context. It's powered by a `leaderboard_this_week()` database function (in `schema.sql`) that only ever returns those aggregate numbers — it can't be used to see anyone's individual exercises, weights, or reps.

If someone signed up before you added the leaderboard (or their email confirmation flow got interrupted), they'll be prompted for a display name the next time they open the app — no data is lost either way.

## Notes

- Free tiers: Supabase (500MB DB, more than enough for years of workout logs) and Netlify (100GB bandwidth/month) comfortably cover personal + small group use.
- If you later want Google/Apple sign-in instead of email/password, that's a small change in Supabase Auth settings + a couple of buttons in `src/main.js` — ask and I can add it.
- The visual design (plate rack, PR badges, streak tracking) is unchanged from the version you were using in Claude — this is the same app, now with real accounts and cloud storage.
