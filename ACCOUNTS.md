# Watch Tower · Supabase setup

Use a dedicated [Supabase project](https://supabase.com/dashboard) for the GitHub Pages dashboard. The Python service remains a separate private, single-user app.

## 1. Create the tables

In your project, open **SQL Editor → New query**. Copy [supabase.sql](supabase.sql) and click **Run** once. This creates three tables with row-level security. It does not reset existing data. Only database administrators can assign the single owner.

## 2. Enable passwordless email links

1. In **Authentication → URL Configuration**, use `https://pragatibasutkar.github.io/Watch-tower/` as the Site URL and add that exact address to Redirect URLs. Include the trailing slash.
2. In **Authentication → Providers → Email**, enable email sign-in. Allow new signups and keep email confirmations enabled. Keep the default confirmation link in the Magic Link and Confirm Signup templates for link-based login. For numeric codes, put `<p>Your Watch Tower sign-in code is {{ .Token }}</p>` in both email templates. You can replace the link entirely with this line if mail scanners consume links. Users can then choose **Enter email code** on the dashboard. No code is available from link-only templates.
3. Supabase's default mail service is rate-limited and restricted to project team addresses. Configure custom SMTP in Supabase for public signup. No Google OAuth client is required.
4. Select **Sign in with email** and open the newest link in the same browser profile and device. A new tab is fine. Requesting another link replaces the previous browser verifier.

## 3. Connect the site

Find the **Project URL** and **Publishable key** in **Connect** or **Project Settings → Data API / API Keys**. In [supabase-config.js](supabase-config.js), set the public fields and publish to main.

```js
const supabaseConfig = {
  url: "https://PROJECT_REF.supabase.co",
  key: "sb_publishable_REPLACE_WITH_PUBLIC_KEY"
};
```

Only these two public fields belong in the website. Never share database passwords, OAuth secrets, personal access tokens, secret keys or service_role keys. Until configured, the dashboard stays in guest mode.

## 4. Assign the owner

Sign into Watch Tower with the intended email address first. In **Authentication → Users** confirm its verified email and user ID. In the SQL Editor run the following once, replacing the example email with the owner's exact verified email address. Keep the edited query out of the public repository.

```sql
insert into public.wt_owner (user_id)
select u.id from auth.users u
where lower(u.email) = lower('replace-me@example.com')
  and u.email_confirmed_at is not null
  and exists (
    select 1 from auth.identities i
    where i.user_id = u.id and i.provider = 'email'
      and lower(i.identity_data->>'email') = lower(u.email)
  )
returning user_id;
```

Check that the returned UUID matches the intended user in Authentication. Zero rows means no matching account. Refresh Watch Tower to see **Owner admin**. Only this account can publish or clear the dashboard notice. It cannot read other users' workspaces. Project administrators retain database access.

## Data and verification

Guest apps remain on the device. Use **Account settings → Copy guest apps** only on a trusted device to import your own data. The guest copy stays on that device. Never put secrets in a monitored URL.

Sign in with two separate browser profiles and verify account isolation and owner visibility. Change a rule, wait for **Saved to account**, sign out and sign in again. Apps, history, theme, rules and alert preferences should return. Existing retention limits apply. An internet connection is required for cloud saves. Each tab has a separate session. Use one monitoring tab per account. Concurrent changes trigger a warning to reload, which discards unsaved edits. All projects on the same GitHub Pages hostname share a browser origin. Use a dedicated domain if other projects there are untrusted.

Run `python tests/accounts.py` for the simulated two-user browser test. Run `npm install --no-save --package-lock=false @electric-sql/pglite@0.3.14` and `node tests/supabase.mjs` in a disposable checkout for local PostgreSQL tests with a simulated Supabase identity function.
