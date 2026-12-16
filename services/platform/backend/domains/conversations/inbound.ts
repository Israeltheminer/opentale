import type { Sql, TransactionSql } from 'postgres';

import { emailDomain } from '../../../lib/shared/conversations/reply-from.ts';
import { looksLikeEmailAddress } from '../../../lib/shared/utils/email-address.ts';
import { storedImapFromAddress } from '../../core/connector_credentials/imap_from_address.ts';
import { normalizeExternalMessageId } from '../../core/conversations/ingest/normalize_external_message_id.ts';
import { isUniqueViolation } from '../../db/sql.ts';
import { configuredSendingDomain } from './senders.ts';
import {
  addMessageToConversation,
  ConversationError,
  createConversation,
} from './service.ts';

export interface InboundEmailAddress {
  address: string;
  name?: string;
}

export interface IngestInboundEmailArgs {
  organizationId: string;
  credentialId?: string;
  from: InboundEmailAddress;
  to: string;
  cc?: string[];
  subject?: string;
  text?: string;
  html?: string;
  messageId?: string;
  inReplyTo?: string;
  references?: string;
  receivedAtMs?: number;
}

export interface IngestInboundEmailResult {
  conversationId: string;
  messageId: string;
  assigneeUserId: string | null;
  deduplicated: boolean;
}

function collectThreadCandidates(args: {
  inReplyTo?: string;
  references?: string;
}): string[] {
  const inReplyTo = normalizeExternalMessageId(args.inReplyTo);
  if (!inReplyTo) return [];

  const candidates = [inReplyTo];
  const seen = new Set(candidates);
  if (args.references) {
    const refs = args.references
      .split(/\s+/)
      .map((id) => normalizeExternalMessageId(id))
      .filter((id): id is string => Boolean(id));
    for (let i = refs.length - 1; i >= 0; i--) {
      const id = refs[i];
      if (!id || seen.has(id)) continue;
      seen.add(id);
      candidates.push(id);
    }
  }
  return candidates;
}

const EXTERNAL_ID_UNIQUE_INDEX = 'conversation_messages_org_external_unique';

function isExternalMessageIdConflict(error: unknown): boolean {
  if (!isUniqueViolation(error)) return false;
  if (
    error !== null &&
    typeof error === 'object' &&
    'constraint_name' in error &&
    typeof error.constraint_name === 'string' &&
    error.constraint_name.length > 0
  ) {
    return error.constraint_name === EXTERNAL_ID_UNIQUE_INDEX;
  }
  return true;
}

async function findExistingMessageByExternalId(
  db: Sql | TransactionSql,
  organizationId: string,
  externalMessageId: string,
): Promise<IngestInboundEmailResult | null> {
  const existing = await db<{ conversationId: string; messageId: string }[]>`
    SELECT m.conversation_id AS "conversationId", m.id AS "messageId"
    FROM app.conversation_messages m
    WHERE m.org_id = ${organizationId}
      AND m.external_message_id = ${externalMessageId}
    LIMIT 1
  `;
  const match = existing[0];
  if (!match) return null;
  const convRows = await db<{ assigneeUserId: string | null }[]>`
    SELECT assignee_user_id AS "assigneeUserId"
    FROM app.conversations
    WHERE id = ${match.conversationId}
    LIMIT 1
  `;
  return {
    conversationId: match.conversationId,
    messageId: match.messageId,
    assigneeUserId: convRows[0]?.assigneeUserId ?? null,
    deduplicated: true,
  };
}

/**
 * Ingest a single inbound email (e.g. from Cloudflare Email Routing) into an
 * org member's personal Tale Inbox, or thread a reply onto an existing
 * conversation via `In-Reply-To` / `References`.
 */
export async function ingestInboundEmail(
  sql: Sql,
  args: IngestInboundEmailArgs,
): Promise<IngestInboundEmailResult> {
  const normalizedFrom = args.from.address.trim().toLowerCase();
  const normalizedTo = args.to.trim().toLowerCase();
  if (
    !looksLikeEmailAddress(normalizedFrom) ||
    !looksLikeEmailAddress(normalizedTo)
  ) {
    throw new ConversationError(
      'invalid_email_address',
      'Valid sender and recipient addresses are required',
      400,
    );
  }

  const normalizedMessageId = normalizeExternalMessageId(args.messageId);
  const receivedAtMs = args.receivedAtMs ?? Date.now();
  const receivedIso = new Date(receivedAtMs).toISOString();
  const content = args.html?.trim()
    ? args.html
    : args.text?.trim()
      ? args.text
      : '';
  const subject = args.subject?.trim() || '(no subject)';
  const senderLabel = args.from.name?.trim()
    ? `${args.from.name.trim()} <${normalizedFrom}>`
    : normalizedFrom;

  try {
    return await sql.begin(async (tx) => {
      // 1. Idempotency by Message-ID within this organization.
      if (normalizedMessageId) {
        const existing = await findExistingMessageByExternalId(
          tx,
          args.organizationId,
          normalizedMessageId,
        );
        if (existing) {
          return existing;
        }
      }

      // 2. Resolve the active imap-smtp credential: prefer an exact mailbox
      //    address match before falling back to a domain-level credential.
      const toDomain = emailDomain(normalizedTo);
      const credRows = await tx<
        {
          id: string;
          config: Record<string, string | number | boolean> | null;
        }[]
      >`
        SELECT id, config
        FROM app.connector_credentials
        WHERE org_id = ${args.organizationId}
          AND status = 'active'
          AND connector_slug = 'imap-smtp'
        ORDER BY is_default DESC, name ASC
      `;
      const matchedCredential =
        args.credentialId !== undefined
          ? credRows.find((row) => row.id === args.credentialId)
          : (credRows.find(
              (row) =>
                storedImapFromAddress({
                  config: row.config ?? undefined,
                })
                  ?.trim()
                  .toLowerCase() === normalizedTo,
            ) ??
            credRows.find(
              (row) => configuredSendingDomain(row.config) === toDomain,
            ));
      const credentialId = matchedCredential?.id;

      // 3. Thread reply onto an existing conversation in priority order:
      //    direct In-Reply-To target first, then newest-to-oldest References.
      const candidates = collectThreadCandidates({
        ...(args.inReplyTo !== undefined ? { inReplyTo: args.inReplyTo } : {}),
        ...(args.references !== undefined
          ? { references: args.references }
          : {}),
      });

      let existingConversationId: string | null = null;
      let existingAssigneeUserId: string | null = null;
      for (const candidate of candidates) {
        const msgMatches = await tx<{ conversationId: string }[]>`
          SELECT conversation_id AS "conversationId"
          FROM app.conversation_messages
          WHERE org_id = ${args.organizationId}
            AND external_message_id = ${candidate}
          ORDER BY created_at_ms DESC
          LIMIT 1
        `;
        if (msgMatches[0]?.conversationId) {
          existingConversationId = msgMatches[0].conversationId;
          break;
        }

        const convMatches = await tx<{ id: string }[]>`
          SELECT id
          FROM app.conversations
          WHERE org_id = ${args.organizationId}
            AND external_message_id = ${candidate}
          ORDER BY created_at_ms DESC
          LIMIT 1
        `;
        if (convMatches[0]?.id) {
          existingConversationId = convMatches[0].id;
          break;
        }
      }

      const fromEntry = {
        address: normalizedFrom,
        ...(args.from.name?.trim() ? { name: args.from.name.trim() } : {}),
      };
      const toList = [{ address: normalizedTo }];
      const ccList = args.cc?.length
        ? args.cc.map((addr) => ({ address: addr.trim().toLowerCase() }))
        : undefined;

      if (existingConversationId) {
        const convRows = await tx<
          { status: string | null; assigneeUserId: string | null }[]
        >`
          SELECT status, assignee_user_id AS "assigneeUserId"
          FROM app.conversations
          WHERE id = ${existingConversationId} AND org_id = ${args.organizationId}
          LIMIT 1
        `;
        if (convRows[0]?.status === 'closed') {
          await tx`
            UPDATE app.conversations
            SET status = 'open', status_changed_at_ms = ${Date.now()}
            WHERE id = ${existingConversationId}
              AND org_id = ${args.organizationId}
              AND status = 'closed'
          `;
        }
        existingAssigneeUserId = convRows[0]?.assigneeUserId ?? null;

        const added = await addMessageToConversation(tx, {
          conversationId: existingConversationId,
          organizationId: args.organizationId,
          sender: senderLabel,
          content,
          isCustomer: true,
          status: 'delivered',
          ...(normalizedMessageId !== undefined
            ? { externalMessageId: normalizedMessageId }
            : {}),
          sentAt: receivedAtMs,
          deliveredAt: receivedAtMs,
          connectorName: 'imap-smtp',
          ...(credentialId !== undefined ? { credentialId } : {}),
          metadata: {
            from: [fromEntry],
            to: toList,
            ...(ccList ? { cc: ccList } : {}),
            receivedAt: receivedIso,
            sentAt: receivedIso,
            ...(args.inReplyTo ? { inReplyTo: args.inReplyTo } : {}),
            ...(args.references ? { references: args.references } : {}),
          },
        });
        return {
          conversationId: added.conversationId,
          messageId: added.messageId,
          assigneeUserId: existingAssigneeUserId,
          deduplicated: false,
        };
      }

      // 4. Match recipient email to an active org member so it lands in their personal Inbox.
      const memberRows = await tx<{ userId: string }[]>`
        SELECT m."userId"
        FROM "member" m
        JOIN "user" u ON u."id" = m."userId"
        WHERE m."organizationId" = ${args.organizationId}
          AND lower(m."role") <> 'disabled'
          AND lower(u."email") = ${normalizedTo}
        LIMIT 1
      `;
      const assigneeUserId = memberRows[0]?.userId ?? null;

      // 5. Find or create sender contact.
      const contactRows = await tx<{ id: string }[]>`
        SELECT id FROM app.contacts
        WHERE org_id = ${args.organizationId}
          AND lower(email) = ${normalizedFrom}
          AND lifecycle_status IS DISTINCT FROM 'trashed'
        ORDER BY created_at_ms ASC, id ASC
        LIMIT 1
      `;
      let contactId = contactRows[0]?.id;
      if (!contactId) {
        const now = Date.now();
        const insertedContact = await tx<{ id: string }[]>`
          INSERT INTO app.contacts (
            org_id, name, email, source, tags, created_at_ms, updated_at_ms
          ) VALUES (
            ${args.organizationId},
            ${args.from.name?.trim() || normalizedFrom},
            ${normalizedFrom},
            'conversation',
            ${[]},
            ${now},
            ${now}
          )
          RETURNING id
        `;
        contactId = insertedContact[0]?.id;
      }

      const conversationId = await createConversation(tx, {
        organizationId: args.organizationId,
        ...(contactId !== undefined ? { contactId } : {}),
        ...(assigneeUserId !== null ? { assigneeUserId } : {}),
        ...(normalizedMessageId !== undefined
          ? { externalMessageId: normalizedMessageId }
          : {}),
        subject,
        channel: 'email',
        direction: 'inbound',
        connectorName: 'imap-smtp',
        metadata: {
          from: [fromEntry],
          to: toList,
          ...(ccList ? { cc: ccList } : {}),
          receivedAt: receivedIso,
          sentAt: receivedIso,
          body: content || null,
        },
      });

      const added = await addMessageToConversation(tx, {
        conversationId,
        organizationId: args.organizationId,
        sender: senderLabel,
        content,
        isCustomer: true,
        status: 'delivered',
        ...(normalizedMessageId !== undefined
          ? { externalMessageId: normalizedMessageId }
          : {}),
        sentAt: receivedAtMs,
        deliveredAt: receivedAtMs,
        connectorName: 'imap-smtp',
        ...(credentialId !== undefined ? { credentialId } : {}),
        metadata: {
          from: [fromEntry],
          to: toList,
          ...(ccList ? { cc: ccList } : {}),
          receivedAt: receivedIso,
          sentAt: receivedIso,
        },
      });

      return {
        conversationId: added.conversationId,
        messageId: added.messageId,
        assigneeUserId,
        deduplicated: false,
      };
    });
  } catch (error) {
    if (normalizedMessageId && isExternalMessageIdConflict(error)) {
      const winner = await findExistingMessageByExternalId(
        sql,
        args.organizationId,
        normalizedMessageId,
      );
      if (winner) return winner;
    }
    throw error;
  }
}
