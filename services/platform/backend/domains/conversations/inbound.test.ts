/**
 * Unit tests for inbound personal email ingestion, member Inbox routing,
 * In-Reply-To threading, and Message-ID idempotency.
 */

import type { Sql } from 'postgres';
import { describe, expect, it } from 'vitest';

import { ingestInboundEmail } from './inbound.ts';

interface MockState {
  credentials: Array<{
    id: string;
    orgId: string;
    connectorSlug: string;
    status: string;
    config: Record<string, string | number | boolean> | null;
  }>;
  members: Array<{
    orgId: string;
    userId: string;
    role: string;
    email: string;
  }>;
  contacts: Array<{ id: string; orgId: string; email: string }>;
  conversations: Array<{
    id: string;
    orgId: string;
    assigneeUserId: string | null;
    externalMessageId: string | null;
    status: string;
    lastMessageAt: number | null;
    connectorName: string | null;
    metadata: Record<string, unknown> | null;
  }>;
  messages: Array<{
    id: string;
    orgId: string;
    conversationId: string;
    externalMessageId: string | null;
  }>;
}

function sqlDouble(state: MockState): Sql {
  let seq = 0;

  const exec = (
    strings: TemplateStringsArray,
    ...values: unknown[]
  ): Promise<unknown[]> => {
    const text = strings.join('?').replace(/\s+/g, ' ').trim();

    if (text.includes('FROM app.conversation_messages m')) {
      const [orgId, msgId] = values;
      return Promise.resolve(
        state.messages
          .filter((m) => m.orgId === orgId && m.externalMessageId === msgId)
          .map((m) => ({ conversationId: m.conversationId, messageId: m.id })),
      );
    }

    if (text.startsWith('SELECT id, config FROM app.connector_credentials')) {
      const [orgId] = values;
      return Promise.resolve(
        state.credentials.filter(
          (c) =>
            c.orgId === orgId &&
            c.status === 'active' &&
            c.connectorSlug === 'imap-smtp',
        ),
      );
    }

    if (
      text.includes(
        'SELECT conversation_id AS "conversationId" FROM app.conversation_messages',
      )
    ) {
      const [orgId, candidates] = values;
      const list = Array.isArray(candidates) ? candidates : [];
      return Promise.resolve(
        state.messages
          .filter(
            (m) =>
              m.orgId === orgId &&
              m.externalMessageId !== null &&
              list.includes(m.externalMessageId),
          )
          .map((m) => ({ conversationId: m.conversationId })),
      );
    }

    if (
      text.startsWith(
        'SELECT status, assignee_user_id AS "assigneeUserId" FROM app.conversations',
      )
    ) {
      const [id, orgId] = values;
      return Promise.resolve(
        state.conversations
          .filter((c) => c.id === id && c.orgId === orgId)
          .map((c) => ({
            status: c.status,
            assigneeUserId: c.assigneeUserId,
          })),
      );
    }

    if (text.startsWith('SELECT m."userId" FROM "member" m')) {
      const [orgId, email] = values;
      return Promise.resolve(
        state.members
          .filter(
            (m) =>
              m.orgId === orgId &&
              m.role !== 'disabled' &&
              m.email.toLowerCase() === String(email).toLowerCase(),
          )
          .map((m) => ({ userId: m.userId })),
      );
    }

    if (text.startsWith('SELECT id FROM app.contacts')) {
      const [orgId, email] = values;
      return Promise.resolve(
        state.contacts.filter(
          (c) =>
            c.orgId === orgId &&
            c.email.toLowerCase() === String(email).toLowerCase(),
        ),
      );
    }

    if (text.startsWith('INSERT INTO app.contacts')) {
      const [orgId, , email] = values;
      const id = `ct-${++seq}`;
      state.contacts.push({
        id,
        orgId: String(orgId),
        email: String(email),
      });
      return Promise.resolve([{ id }]);
    }

    if (text.startsWith('INSERT INTO app.conversations')) {
      const [orgId, , assigneeUserId, , externalMessageId, , status] = values;
      const id = `conv-${++seq}`;
      state.conversations.push({
        id,
        orgId: String(orgId),
        assigneeUserId:
          typeof assigneeUserId === 'string' ? assigneeUserId : null,
        externalMessageId:
          typeof externalMessageId === 'string' ? externalMessageId : null,
        status: String(status),
        lastMessageAt: null,
        connectorName: 'imap-smtp',
        metadata: null,
      });
      return Promise.resolve([{ id }]);
    }

    if (
      text.includes('FROM app.conversations WHERE id = ? LIMIT 1 FOR UPDATE')
    ) {
      const [, convId] = values;
      return Promise.resolve(
        state.conversations
          .filter((c) => c.id === convId)
          .map((c) => ({
            id: c.id,
            organizationId: c.orgId,
            assigneeUserId: c.assigneeUserId,
            status: c.status,
            lastMessageAt: c.lastMessageAt,
            connectorName: c.connectorName,
            metadata: c.metadata,
          })),
      );
    }

    if (text.startsWith('INSERT INTO app.conversation_messages')) {
      const [orgId, conversationId, , , externalMessageId] = values;
      const id = `msg-${++seq}`;
      state.messages.push({
        id,
        orgId: String(orgId),
        conversationId: String(conversationId),
        externalMessageId:
          typeof externalMessageId === 'string' ? externalMessageId : null,
      });
      return Promise.resolve([{ id }]);
    }

    if (text.startsWith('INSERT INTO app.audit_logs')) {
      return Promise.resolve([{ id: `audit-${++seq}` }]);
    }

    if (text.startsWith('SELECT COUNT(*)::int')) {
      return Promise.resolve([{ count: 0 }]);
    }

    return Promise.resolve([]);
  };

  const tx = Object.assign(exec, {
    unsafe: (s: string) => s,
    json: (v: unknown) => v,
    savepoint: async <T>(fn: (s: unknown) => Promise<T>) => fn(exec),
  });

  const sql = Object.assign(exec, {
    begin: async <T>(fn: (txArg: unknown) => Promise<T>) => fn(tx),
    unsafe: (s: string) => s,
    json: (v: unknown) => v,
  });

  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test double
  return sql as unknown as Sql;
}

describe('ingestInboundEmail', () => {
  it('routes a new personal email to the matching org member inbox and deduplicates repeats', async () => {
    const state: MockState = {
      credentials: [
        {
          id: 'cred-activ',
          orgId: 'org-1',
          connectorSlug: 'imap-smtp',
          status: 'active',
          config: { sendingDomain: 'activ.ng' },
        },
      ],
      members: [
        {
          orgId: 'org-1',
          userId: 'user-israel',
          role: 'owner',
          email: 'israeliyanda@activ.ng',
        },
      ],
      contacts: [],
      conversations: [],
      messages: [],
    };
    const sql = sqlDouble(state);

    const first = await ingestInboundEmail(sql, {
      organizationId: 'org-1',
      from: { address: 'Client@Example.com', name: 'Alex Client' },
      to: 'IsraelIyanda@activ.ng',
      subject: 'Project quote',
      text: 'Hello Israel',
      messageId: '<Inbound-1@example.com>',
    });

    expect(first.deduplicated).toBe(false);
    expect(first.assigneeUserId).toBe('user-israel');
    expect(state.conversations).toHaveLength(1);
    expect(state.conversations[0]?.assigneeUserId).toBe('user-israel');
    expect(state.contacts).toHaveLength(1);

    const duplicate = await ingestInboundEmail(sql, {
      organizationId: 'org-1',
      from: { address: 'client@example.com' },
      to: 'israeliyanda@activ.ng',
      subject: 'Project quote',
      text: 'Hello Israel',
      messageId: 'Inbound-1@example.com',
    });
    expect(duplicate.deduplicated).toBe(true);
    expect(duplicate.conversationId).toBe(first.conversationId);
    expect(state.messages).toHaveLength(1);
  });

  it('threads an external reply onto an existing conversation via In-Reply-To', async () => {
    const state: MockState = {
      credentials: [
        {
          id: 'cred-activ',
          orgId: 'org-1',
          connectorSlug: 'imap-smtp',
          status: 'active',
          config: { sendingDomain: 'activ.ng' },
        },
      ],
      members: [],
      contacts: [],
      conversations: [
        {
          id: 'conv-existing',
          orgId: 'org-1',
          assigneeUserId: 'user-favour',
          externalMessageId: 'outbound-1@resend.dev',
          status: 'closed',
          lastMessageAt: 1000,
          connectorName: 'imap-smtp',
          metadata: null,
        },
      ],
      messages: [
        {
          id: 'msg-outbound',
          orgId: 'org-1',
          conversationId: 'conv-existing',
          externalMessageId: 'outbound-1@resend.dev',
        },
      ],
    };
    const sql = sqlDouble(state);

    const reply = await ingestInboundEmail(sql, {
      organizationId: 'org-1',
      from: { address: 'partner@external.org' },
      to: 'favourdowolemi@activ.ng',
      subject: 'Re: Partnership',
      text: 'Sounds good!',
      messageId: '<reply-2@external.org>',
      inReplyTo: '<outbound-1@resend.dev>',
    });

    expect(reply.deduplicated).toBe(false);
    expect(reply.conversationId).toBe('conv-existing');
    expect(reply.assigneeUserId).toBe('user-favour');
    expect(state.conversations).toHaveLength(1);
    expect(state.messages).toHaveLength(2);
  });
});
