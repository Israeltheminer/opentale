-- Sender addresses an organization has blocked via Mark as spam.
--
-- Marking a conversation as spam is two facts: this conversation is junk
-- (`app.conversations.status = 'spam'`), and this customer From address is
-- blocked for the org so the next *new* inbound thread from that address is
-- created as spam. Reopening (or any flip out of spam) lifts the block.
-- Same-thread replies already stay on the spam conversation via
-- In-Reply-To / References; existing open threads from the sender are left
-- alone. Exact address only (lowercased), not domain.
--
-- Written by the Inbox spam/reopen doors (`domains/conversations/service.ts`);
-- read when a conversation is created without an explicit status
-- (`resolveConversationCreateStatus`). Deleting the organization deletes
-- these rows with every other `app` table keyed by `org_id`.
--
-- Rolling-deploy safe: a new table the previous image never reads. While the
-- previous image still serves, a block made on the new one does not auto-spam
-- new threads on the old one; the block holds from the moment the roll ends.

CREATE TABLE IF NOT EXISTS app.conversation_blocked_senders (
  org_id text NOT NULL,
  -- Customer From address, stored lowercased. Unique per org.
  email text NOT NULL,
  blocked_by text NOT NULL,
  blocked_at_ms bigint NOT NULL,
  -- Conversation whose Mark as spam wrote this row (audit trail only).
  source_conversation_id text,
  PRIMARY KEY (org_id, email)
);

-- Lookup at create is always (org_id, email); the primary key covers it.
-- Source conversation is retained only for the audit trail and is not
-- queried in the hot path.
