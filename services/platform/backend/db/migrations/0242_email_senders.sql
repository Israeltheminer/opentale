-- Verified outbound email senders per organization (`app.email_senders`).
--
-- Each row authorizes either a verified sending domain (`kind = 'domain'`,
-- e.g. `activ.ng`) or a verified address (`kind = 'address'`, e.g.
-- `admin@activ.ng`) to send outbound mail through a linked `imap-smtp`
-- connector credential (`credential_id`, e.g. a Resend SMTP relay).
--
-- A verified domain allows any member of the organization whose Tale account
-- email belongs to that domain to send as their own address (never as another
-- member's address). A verified address with `scope = 'org'` allows any editor+
-- in the organization to send from that shared address; `scope = 'self'`
-- restricts it to the member whose account email matches `value` or
-- `owner_user_id`.
--
-- Written by the Settings -> Connectors -> Email Senders endpoints
-- (`domains/conversations/senders.ts`); read by the composer's sender picker
-- (`GET /api/app/conversations/senders`), the outbound send guard
-- (`assertSenderAllowed`), and the `imap-smtp.send` native allowlist.
-- Deleting the organization deletes these rows with every other org-scoped
-- table.
--
-- Rolling-deploy safe: a new table the previous image never reads.

CREATE TABLE IF NOT EXISTS app.email_senders (
  id text PRIMARY KEY,
  org_id text NOT NULL,
  credential_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('domain', 'address')),
  -- Domain name (e.g. 'activ.ng') or email address (e.g. 'admin@activ.ng'),
  -- always stored trimmed and lowercased. Unique per org + kind.
  value text NOT NULL,
  display_name text,
  scope text NOT NULL DEFAULT 'org' CHECK (scope IN ('org', 'self')),
  owner_user_id text,
  verification_status text NOT NULL DEFAULT 'pending' CHECK (verification_status IN ('pending', 'verified', 'failed')),
  verification_error text,
  verified_at_ms bigint,
  created_by text NOT NULL,
  created_at_ms bigint NOT NULL,
  updated_at_ms bigint NOT NULL,
  UNIQUE (org_id, kind, value)
);

CREATE INDEX IF NOT EXISTS email_senders_org_status_idx
  ON app.email_senders (org_id, verification_status);

CREATE INDEX IF NOT EXISTS email_senders_credential_idx
  ON app.email_senders (org_id, credential_id);
