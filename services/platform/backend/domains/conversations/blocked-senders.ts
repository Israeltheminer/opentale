import type { TransactionSql } from 'postgres';

import { contactEmailFromConversationMetadata } from '../../core/conversations/ingest/resolve_contact_email.ts';

/**
 * Org-scoped From-address blocks written by Mark as spam / lifted by Reopen.
 *
 * Helpdesk-standard: spam is this conversation *and* this sender for later
 * new threads. Exact lowercased address only; no domain rules. Mail still
 * lands under Spam so a person can reopen it.
 */

type ConversationStatus = 'open' | 'closed' | 'spam' | 'archived';

/** Lowercase + trim; empty becomes undefined (nothing to block). */
export function normalizeBlockedSenderEmail(
  email: string | null | undefined,
): string | undefined {
  const normalized = email?.trim().toLowerCase();
  return normalized === undefined || normalized === '' ? undefined : normalized;
}

/**
 * The customer address a conversation carries for the block list.
 *
 * Inbound: metadata From, else the linked contact. Outbound Compose stamps
 * `metadata.to` with the *mailbox* (see `inboundRecipientAddress`); the
 * customer is the linked contact only — never that mailbox.
 */
export async function customerEmailForSenderBlock(
  tx: TransactionSql,
  args: {
    organizationId: string;
    metadata: unknown;
    direction: 'inbound' | 'outbound' | null;
    contactId: string | null;
  },
): Promise<string | undefined> {
  if (args.direction !== 'outbound') {
    const fromMetadata = contactEmailFromConversationMetadata(
      args.metadata,
      'inbound',
    );
    const normalized = normalizeBlockedSenderEmail(fromMetadata);
    if (normalized !== undefined) return normalized;
  }
  if (!args.contactId) return undefined;
  const rows = await tx<{ email: string | null }[]>`
    SELECT email FROM app.contacts
    WHERE id = ${args.contactId} AND org_id = ${args.organizationId}
    LIMIT 1
  `;
  return normalizeBlockedSenderEmail(rows[0]?.email);
}

export async function isSenderBlocked(
  tx: TransactionSql,
  organizationId: string,
  email: string,
): Promise<boolean> {
  const normalized = normalizeBlockedSenderEmail(email);
  if (normalized === undefined) return false;
  const rows = await tx<{ email: string }[]>`
    SELECT email FROM app.conversation_blocked_senders
    WHERE org_id = ${organizationId} AND email = ${normalized}
    LIMIT 1
  `;
  return rows[0] !== undefined;
}

export async function blockSender(
  tx: TransactionSql,
  args: {
    organizationId: string;
    email: string;
    blockedBy: string;
    blockedAtMs: number;
    sourceConversationId?: string;
  },
): Promise<void> {
  const normalized = normalizeBlockedSenderEmail(args.email);
  if (normalized === undefined) return;
  await tx`
    INSERT INTO app.conversation_blocked_senders (
      org_id, email, blocked_by, blocked_at_ms, source_conversation_id
    ) VALUES (
      ${args.organizationId}, ${normalized}, ${args.blockedBy},
      ${args.blockedAtMs}, ${args.sourceConversationId ?? null}
    )
    ON CONFLICT (org_id, email) DO UPDATE SET
      blocked_by = EXCLUDED.blocked_by,
      blocked_at_ms = EXCLUDED.blocked_at_ms,
      source_conversation_id = EXCLUDED.source_conversation_id
  `;
}

export async function unblockSender(
  tx: TransactionSql,
  organizationId: string,
  email: string,
): Promise<void> {
  const normalized = normalizeBlockedSenderEmail(email);
  if (normalized === undefined) return;
  await tx`
    DELETE FROM app.conversation_blocked_senders
    WHERE org_id = ${organizationId} AND email = ${normalized}
  `;
}

/** Lift every block this conversation wrote, even if its contact later changed. */
export async function unblockSendersFromConversation(
  tx: TransactionSql,
  organizationId: string,
  conversationId: string,
): Promise<void> {
  await tx`
    DELETE FROM app.conversation_blocked_senders
    WHERE org_id = ${organizationId}
      AND source_conversation_id = ${conversationId}
  `;
}

/**
 * Keep the block list in step with a status flip: into spam upserts the
 * customer address; out of spam deletes it. No address → no-op.
 */
export async function syncSenderBlockForStatusFlip(
  tx: TransactionSql,
  args: {
    organizationId: string;
    conversationId: string;
    from: string | null;
    to: ConversationStatus;
    metadata: unknown;
    direction: 'inbound' | 'outbound' | null;
    contactId: string | null;
    actorUserId: string;
    now: number;
  },
): Promise<void> {
  const enteredSpam = args.to === 'spam' && args.from !== 'spam';
  const leftSpam = args.from === 'spam' && args.to !== 'spam';
  if (!enteredSpam && !leftSpam) return;

  if (enteredSpam) {
    const email = await customerEmailForSenderBlock(tx, {
      organizationId: args.organizationId,
      metadata: args.metadata,
      direction: args.direction,
      contactId: args.contactId,
    });
    if (email === undefined) return;
    await blockSender(tx, {
      organizationId: args.organizationId,
      email,
      blockedBy: args.actorUserId,
      blockedAtMs: args.now,
      sourceConversationId: args.conversationId,
    });
    return;
  }

  await unblockSendersFromConversation(
    tx,
    args.organizationId,
    args.conversationId,
  );
  const email = await customerEmailForSenderBlock(tx, {
    organizationId: args.organizationId,
    metadata: args.metadata,
    direction: args.direction,
    contactId: args.contactId,
  });
  if (email !== undefined) {
    await unblockSender(tx, args.organizationId, email);
  }
}

/**
 * Default status for a new conversation when the caller omitted one: spam
 * when inbound and the customer From (or contact email) is blocked; else
 * open. Explicit status from the caller wins and is not overridden.
 */
export async function resolveConversationCreateStatus(
  tx: TransactionSql,
  args: {
    organizationId: string;
    status?: ConversationStatus;
    direction?: 'inbound' | 'outbound';
    metadata?: Record<string, unknown>;
    contactId?: string;
  },
): Promise<ConversationStatus> {
  if (args.status !== undefined) return args.status;
  if (args.direction === 'inbound') {
    const email = await customerEmailForSenderBlock(tx, {
      organizationId: args.organizationId,
      metadata: args.metadata ?? null,
      direction: 'inbound',
      contactId: args.contactId ?? null,
    });
    if (
      email !== undefined &&
      (await isSenderBlocked(tx, args.organizationId, email))
    ) {
      return 'spam';
    }
  }
  return 'open';
}
