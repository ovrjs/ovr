---
"ovr": patch
---

`auth.login(c, user, { passkey: false })` lets the session allow an agent on the consent page without a passkey, for an account with none, such as an app directory's reviewer's sample account. Once the account has a passkey, Allow asks for it. Auth's migration `auth:2` adds the `passkey` column to `auth_sessions`, so run `database.migrate()` before deploying.
