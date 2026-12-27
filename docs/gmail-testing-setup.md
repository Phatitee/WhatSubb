# Gmail sync for invited testers

This guide sets up **Account → Bill import → Find subscriptions in Gmail** for a small group of invited testers, using a Google Cloud project that is kept apart from production. The OAuth app stays in **Testing** and is never published.

- One OAuth client serves every tester. Each tester authorizes their own mailbox with **Connect Gmail**.
- WhatSubb asks Google for one scope only: `https://www.googleapis.com/auth/gmail.readonly`.
- Ordinary sign-in (email and password, or Google sign-in) does not depend on any of this. Gmail access is asked for only when someone presses Connect Gmail.

All values below are placeholders. Keep real client secrets, the encryption key and tokens out of the repository, the browser, screenshots and logs.

## 1. Google Cloud project (once)

1. In the [Google Cloud console](https://console.cloud.google.com/), create a project for testing, for example `whatsubb-gmail-testing`. Don't reuse the production sign-in project.
2. **APIs & Services → Library → Gmail API → Enable.** If this is missed, WhatSubb says "Gmail sync isn't set up correctly on this server" and keeps each tester's connection.
3. **Google Auth Platform → Branding:** set the app name (WhatSubb), a support email and the developer contact email.
4. **Google Auth Platform → Audience:** choose **External**. Leave the publishing status on **Testing**. Don't press **Publish app**.
5. **Audience → Test users → Add users:** add each invited tester's Google account. Testing allows up to 100 test users.
6. **Google Auth Platform → Data Access → Add or remove scopes:** add `https://www.googleapis.com/auth/gmail.readonly` only.
7. **Google Auth Platform → Clients → Create client:** type **Web application**, name it for the test environment. Under **Authorized redirect URIs** add exactly:

   ```
   <WEB_ORIGIN>/api/v1/email-accounts/gmail/callback
   ```

   `<WEB_ORIGIN>` is the test environment's web address, with no trailing slash, for example `https://whatsubb-test.example.test`. It must match the API's `WEB_ORIGIN` character for character. Use one client for the test environment, and copy its client ID and secret straight into the server settings below.

Google's rules for Testing: only listed test users can authorize, and each authorization for Gmail ends **seven days** after consent. Google then asks the tester to consent again. See [Manage App Audience](https://support.google.com/cloud/answer/15549945).

## 2. API settings for the test environment

Set these on the API server of the test environment, never in the web app's build or in the repository:

```
WEB_ORIGIN=https://whatsubb-test.example.test
GMAIL_CLIENT_ID=<client id from step 7>
GMAIL_CLIENT_SECRET=<client secret from step 7>
EMAIL_TOKEN_ENCRYPTION_KEY=<output of: openssl rand -base64 32>
GMAIL_OAUTH_TESTING=1
```

- Generate `EMAIL_TOKEN_ENCRYPTION_KEY` **once** with `openssl rand -base64 32` and keep it. It encrypts each tester's Google grant. If it changes, stored grants can't be read and every tester sees **Reconnect Gmail**.
- `GMAIL_OAUTH_TESTING=1` makes WhatSubb tell testers that only invited accounts can connect and that Google asks them to reconnect every seven days.
- Set `GMAIL_CLIENT_ID` and `GMAIL_CLIENT_SECRET` explicitly. Without them the API falls back to `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, the sign-in client, which is not the testing project.
- When a setting is missing or the key is not 32 bytes, Gmail stays off, the rest of WhatSubb keeps working, and the API prints one start-up line naming the settings, for example `Gmail sync is off: missing GMAIL_CLIENT_SECRET.` It never prints a value.

## 3. Inviting a tester

1. Add their Google account under **Audience → Test users** (step 5).
2. Ask them to sign in to WhatSubb as usual, open **Account → Bill import → Find subscriptions in Gmail**, pick a search range and press **Connect Gmail**.
3. Google shows a warning that the app isn't verified. Testers choose **Continue**, then allow read access to Gmail.
4. On return, review the range and press **Search Gmail** to start the background search. Found payments wait in **Pending Review** and become subscriptions only when the tester confirms them.

## 4. What testers may see

| Situation | What WhatSubb says | What to do |
|---|---|---|
| Tester pressed Cancel, or the account is not on the test user list | Google didn't give WhatSubb access; while testing, the account may not be invited yet | Add the account under Test users if needed; the tester presses **Try again** |
| Gmail read access left unticked on Google's screen | Read access wasn't allowed | **Try again** and tick the box |
| Sign-in link older than 10 minutes, or used twice | The link expired or was already used | **Try again** |
| Seven days have passed, or access was removed in the Google Account | Gmail access has ended | **Reconnect Gmail**. No new invite and no new credentials are needed; the same mailbox comes back |
| Wrong client, redirect URI, or Gmail API off | Gmail sync isn't set up correctly on this server | Fix the project or settings; testers keep their connection |
| Settings missing on the server | Gmail sync isn't set up on this server yet | Set the settings in section 2 |

Google answers with one generic "access denied" for a Cancel and for an account that isn't a test user, so WhatSubb names both possibilities instead of guessing.

## 5. Manual smoke test (live Google)

Automated tests use a fixture mailbox and never call Google, so they can't show that the live OAuth setup works. Run this once per environment with a test account that holds a few receipt emails:

1. Sign in to WhatSubb with the test account. Confirm sign-in works with Gmail not connected.
2. **Account → Bill import → Find subscriptions in Gmail:** the testing note is shown. Choose **Last 90 days**, press **Connect Gmail**, accept Google's warning and allow read access.
3. Back in Account, check that “Gmail connected” appears and no search starts. Select a different range, switch back to **Last 90 days**, then press **Search Gmail**. Open **Pending Review** to see any results.
4. Choose **Last 12 months** and press **Search Gmail**. Check that yearly plans from earlier in the year appear without duplicating existing items.
5. Choose **New mail only** and press **Search Gmail** twice, waiting for each search to finish. No new cards appear unless new receipts arrived.
6. Press **Disconnect**. Open **Add a bill → Find in Gmail** and connect the same Google account. Check that you return to that step, the mailbox is connected and you can change the range before searching.
7. Sign in with a Google account that is **not** a test user and press **Connect Gmail**. Google blocks it; back in WhatSubb (or after returning with the browser's Back button) nothing changed and the rest of the app works.
8. Optional: remove WhatSubb's access in the test account's Google Account settings, press **Search Gmail**, and check that **Reconnect Gmail** appears.

Do not publish the OAuth app or change production credentials as part of this test.
