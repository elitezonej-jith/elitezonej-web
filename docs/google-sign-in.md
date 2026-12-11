# Google sign-in (storefront customers)

"Continue with Google" on `/login` and `/signup` uses Firebase Auth
(`GoogleAuthProvider`, popup with a redirect fallback when the popup is blocked).
The browser sends only the Firebase ID token to `signInWithGoogleAction`
(`app/login/google-actions.ts`). The server verifies it with firebase-admin, then
starts the normal customer session cookie. The Firebase client session is thrown
away straight after.

## One-time setup

1. **Firebase console → Authentication → Sign-in method → Google → Enable.**
   Set the project support email.
2. **Authentication → Settings → Authorized domains**: add `elitezonej.com`,
   `www.elitezonej.com` and `localhost`. Add any preview/staging hosts you sign
   in from too. Otherwise the popup fails with `auth/unauthorized-domain`.
3. **Account linking:** leave the default "Link accounts that use the same
   email" (one account per email address).
4. If the redirect fallback must work in Safari or other browsers that block
   third-party storage, follow Firebase's "redirect best practices". For
   example, serve the auth handler from your own domain and set
   `NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN` to it. The popup flow (the default) does
   not need this.

## Environment variables

Phone verification at checkout already uses these, so no new variables are needed.

| Variable | Side | Purpose |
|---|---|---|
| `NEXT_PUBLIC_FIREBASE_API_KEY` | client | Firebase web config |
| `NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN` | client | Hosts the Google popup/redirect handler |
| `NEXT_PUBLIC_FIREBASE_PROJECT_ID` | client | Firebase web config |
| `NEXT_PUBLIC_FIREBASE_APP_ID` | client | Firebase web config |
| `FIREBASE_PROJECT_ID` | server | firebase-admin token verification |
| `FIREBASE_CLIENT_EMAIL` | server | firebase-admin service account |
| `FIREBASE_PRIVATE_KEY` | server | Service-account key (raw with `\n` or base64) |

- If the `NEXT_PUBLIC_*` API key or auth domain is missing at build time, the
  button is not rendered.
- If the server credentials are missing, the action fails closed and tells the
  customer to use email sign-in instead.

## Database

Migration `migrations/0015_customer_google_auth.sql` adds the nullable, unique
column `customers.google_uid`. It stores the Google account's subject id. Run
`node db/migrate.mjs`.

## Behaviour

- **Server checks:** the action is rate-limited per IP. The token is checked
  with `verifyIdToken(token, true)`, which covers signature, audience, expiry,
  revocation and disabled users. The provider must be `google.com`,
  `email_verified` must be true, and `auth_time` must be at most 5 minutes old.
- **Account linking:**
  1. Known Google account: the customer is signed in.
  2. Unknown Google account, but its email matches an existing customer: the
     Google account is linked to that customer, who is then signed in. Google
     has verified the email. Linking is refused if that customer is already
     linked to a different Google account.
  3. Otherwise a new customer is created without a password.
- **Google-only accounts** have no password. Password sign-in rejects them.
  The signup form refuses to attach a password to a Google-linked email
  ("account exists, please sign in"). These customers can also sign in with an
  email code.
