---
"ovr": patch
---

Auth's sessions' `passkey` column is in `auth:1`, which changes its checksum, and `auth:2` is gone. A database that applied next.114's `auth:2` drops its row from `migrations` and sets `auth:1`'s checksum to `0cf03b9177f1280559b4a8ed1d47aea1cc5a4c27dd4308513ef227af01b64694`; one that applied an earlier `auth:1` also adds the column with `ALTER TABLE auth_sessions ADD COLUMN passkey boolean NOT NULL DEFAULT true`.
