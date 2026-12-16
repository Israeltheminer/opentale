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
    credentialId?: string | null;
  }>;
  blockedSenders?: Array<{ orgId: string; email: string }>;
  onInsertMessage?: (args: {
    orgId: string;
    conversationId: string;
    externalMessageId: string | null;
  }) => void;
  onBeforeReopenUpdate?: () => void;
  onBeginRollback?: () => void;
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

    if (
      text.startsWith(
        'SELECT assignee_user_id AS "assigneeUserId" FROM app.conversations',
      )
    ) {
      const [id] = values;
      return Promise.resolve(
        state.conversations
          .filter((c) => c.id === id)
          .map((c) => ({ assigneeUserId: c.assigneeUserId })),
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
      const [orgId, candidate] = values;
      return Promise.resolve(
        state.messages
          .filter((m) => m.orgId === orgId && m.externalMessageId === candidate)
          .map((m) => ({ conversationId: m.conversationId })),
      );
    }

    if (
      text.startsWith(
        'SELECT id FROM app.conversations WHERE org_id = ? AND external_message_id = ?',
      )
    ) {
      const [orgId, candidate] = values;
      return Promise.resolve(
        state.conversations
          .filter((c) => c.orgId === orgId && c.externalMessageId === candidate)
          .map((c) => ({ id: c.id })),
      );
    }

    if (text.startsWith('SELECT email FROM app.conversation_blocked_senders')) {
      const [orgId, email] = values;
      const blocked = state.blockedSenders ?? [];
      return Promise.resolve(
        blocked
          .filter(
            (b) =>
              b.orgId === orgId &&
              b.email.toLowerCase() === String(email).toLowerCase(),
          )
          .map((b) => ({ email: b.email })),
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

    if (text.startsWith("UPDATE app.conversations SET status = 'open'")) {
      state.onBeforeReopenUpdate?.();
      const [, id, orgId] = values;
      const requiresClosed = text.includes("status = 'closed'");
      for (const conv of state.conversations) {
        if (
          conv.id === id &&
          conv.orgId === orgId &&
          (!requiresClosed || conv.status === 'closed')
        ) {
          conv.status = 'open';
        }
      }
      return Promise.resolve([]);
    }

    if (text.startsWith('INSERT INTO app.conversation_messages')) {
      const [orgId, conversationId, , , externalMessageId, , , credentialId] =
        values;
      const extId =
        typeof externalMessageId === 'string' ? externalMessageId : null;
      state.onInsertMessage?.({
        orgId: String(orgId),
        conversationId: String(conversationId),
        externalMessageId: extId,
      });
      const id = `msg-${++seq}`;
      state.messages.push({
        id,
        orgId: String(orgId),
        conversationId: String(conversationId),
        externalMessageId: extId,
        credentialId: typeof credentialId === 'string' ? credentialId : null,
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
    begin: async <T>(fn: (txArg: unknown) => Promise<T>) => {
      const contactsLen = state.contacts.length;
      const conversationsLen = state.conversations.length;
      const messagesLen = state.messages.length;
      try {
        return await fn(tx);
      } catch (error) {
        state.contacts.length = contactsLen;
        state.conversations.length = conversationsLen;
        state.messages.length = messagesLen;
        state.onBeginRollback?.();
        throw error;
      }
    },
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
          id: 'cred-acme',
          orgId: 'org-1',
          connectorSlug: 'imap-smtp',
          status: 'active',
          config: { sendingDomain: 'acme.test' },
        },
      ],
      members: [
        {
          orgId: 'org-1',
          userId: 'user-alice',
          role: 'owner',
          email: 'alice@acme.test',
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
      to: 'Alice@acme.test',
      subject: 'Project quote',
      text: 'Hello Alice',
      messageId: '<Inbound-1@example.com>',
    });

    expect(first.deduplicated).toBe(false);
    expect(first.assigneeUserId).toBe('user-alice');
    expect(state.conversations).toHaveLength(1);
    expect(state.conversations[0]?.assigneeUserId).toBe('user-alice');
    expect(state.contacts).toHaveLength(1);

    const duplicate = await ingestInboundEmail(sql, {
      organizationId: 'org-1',
      from: { address: 'client@example.com' },
      to: 'alice@acme.test',
      subject: 'Project quote',
      text: 'Hello Alice',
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
          id: 'cred-acme',
          orgId: 'org-1',
          connectorSlug: 'imap-smtp',
          status: 'active',
          config: { sendingDomain: 'acme.test' },
        },
      ],
      members: [],
      contacts: [],
      conversations: [
        {
          id: 'conv-existing',
          orgId: 'org-1',
          assigneeUserId: 'user-bob',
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
      to: 'bob@acme.test',
      subject: 'Re: Partnership',
      text: 'Sounds good!',
      messageId: '<reply-2@external.org>',
      inReplyTo: '<outbound-1@resend.dev>',
    });

    expect(reply.deduplicated).toBe(false);
    expect(reply.conversationId).toBe('conv-existing');
    expect(reply.assigneeUserId).toBe('user-bob');
    expect(state.conversations).toHaveLength(1);
    expect(state.messages).toHaveLength(2);
  });

  it('prefers direct In-Reply-To target over a newer References match [CONV-R5]', async () => {
    const state: MockState = {
      credentials: [],
      members: [],
      contacts: [],
      conversations: [
        {
          id: 'conv-direct',
          orgId: 'org-1',
          assigneeUserId: 'user-alice',
          externalMessageId: 'msg-a@example.com',
          status: 'open',
          lastMessageAt: 1000,
          connectorName: 'imap-smtp',
          metadata: null,
        },
        {
          id: 'conv-ancestor',
          orgId: 'org-1',
          assigneeUserId: 'user-bob',
          externalMessageId: 'msg-b@example.com',
          status: 'open',
          lastMessageAt: 2000,
          connectorName: 'imap-smtp',
          metadata: null,
        },
      ],
      // Only conversation rows hold the message IDs (or ancestor stored later);
      // direct In-Reply-To (msg-a) must still beat References (msg-b).
      messages: [
        {
          id: 'm-1',
          orgId: 'org-1',
          conversationId: 'conv-direct',
          externalMessageId: 'msg-a@example.com',
        },
        {
          id: 'm-2',
          orgId: 'org-1',
          conversationId: 'conv-ancestor',
          externalMessageId: 'msg-b@example.com',
        },
      ],
    };
    // Reverse messages order to simulate ancestor stored after direct message
    state.messages.reverse();
    const sql = sqlDouble(state);

    const reply = await ingestInboundEmail(sql, {
      organizationId: 'org-1',
      from: { address: 'partner@external.org' },
      to: 'alice@acme.test',
      subject: 'Re: Thread order',
      text: 'Reply to A',
      messageId: '<reply-order@external.org>',
      inReplyTo: '<msg-a@example.com>',
      references: '<msg-b@example.com> <msg-a@example.com>',
    });

    expect(reply.conversationId).toBe('conv-direct');
    expect(reply.assigneeUserId).toBe('user-alice');

    // When In-Reply-To is missing, falls back to References.
    const fallbackReply = await ingestInboundEmail(sql, {
      organizationId: 'org-1',
      from: { address: 'partner@external.org' },
      to: 'alice@acme.test',
      subject: 'Re: Fallback',
      text: 'Reply to missing direct parent',
      messageId: '<reply-fallback@external.org>',
      inReplyTo: '<missing@example.com>',
      references: '<msg-b@example.com> <missing@example.com>',
    });

    expect(fallbackReply.conversationId).toBe('conv-ancestor');
    expect(fallbackReply.assigneeUserId).toBe('user-bob');
  });

  it('resolves new conversations from blocked senders as spam [CONV-R24]', async () => {
    const state: MockState = {
      credentials: [],
      members: [
        {
          orgId: 'org-1',
          userId: 'user-alice',
          role: 'owner',
          email: 'alice@acme.test',
        },
      ],
      contacts: [],
      conversations: [],
      messages: [],
      blockedSenders: [{ orgId: 'org-1', email: 'spammer@bad.example' }],
    };
    const sql = sqlDouble(state);

    const result = await ingestInboundEmail(sql, {
      organizationId: 'org-1',
      from: { address: 'Spammer@Bad.Example' },
      to: 'alice@acme.test',
      subject: 'Buy now',
      text: 'Spam body',
      messageId: '<spam-1@bad.example>',
    });

    expect(result.deduplicated).toBe(false);
    expect(state.conversations[0]?.status).toBe('spam');
  });

  it('handles concurrent unique Message-ID conflicts as deduplicated on both threaded and new-conversation paths', async () => {
    for (const path of ['new', 'threaded'] as const) {
      let seededWinner = false;
      const winnerConvId =
        path === 'threaded' ? 'conv-existing' : 'conv-winner';
      const state: MockState = {
        credentials: [],
        members: [],
        contacts: [],
        conversations:
          path === 'threaded'
            ? [
                {
                  id: 'conv-existing',
                  orgId: 'org-1',
                  assigneeUserId: 'user-alice',
                  externalMessageId: 'parent@example.com',
                  status: 'open',
                  lastMessageAt: 1000,
                  connectorName: 'imap-smtp',
                  metadata: null,
                },
              ]
            : [],
        messages:
          path === 'threaded'
            ? [
                {
                  id: 'msg-parent',
                  orgId: 'org-1',
                  conversationId: 'conv-existing',
                  externalMessageId: 'parent@example.com',
                },
              ]
            : [],
        onInsertMessage: ({ externalMessageId }) => {
          if (externalMessageId === 'race-msg@example.com' && !seededWinner) {
            seededWinner = true;
            throw Object.assign(
              new Error('duplicate key value violates unique constraint'),
              {
                code: '23505',
                constraint_name: 'conversation_messages_org_external_unique',
              },
            );
          }
        },
        onBeginRollback: () => {
          if (path === 'new') {
            state.conversations.push({
              id: winnerConvId,
              orgId: 'org-1',
              assigneeUserId: 'user-alice',
              externalMessageId: 'race-msg@example.com',
              status: 'open',
              lastMessageAt: null,
              connectorName: 'imap-smtp',
              metadata: null,
            });
          }
          state.messages.push({
            id: 'msg-winner',
            orgId: 'org-1',
            conversationId: winnerConvId,
            externalMessageId: 'race-msg@example.com',
          });
        },
      };

      const res = await ingestInboundEmail(sqlDouble(state), {
        organizationId: 'org-1',
        from: { address: 'client@example.com' },
        to: 'alice@acme.test',
        subject: 'Concurrent delivery',
        text: 'Hello',
        messageId: '<race-msg@example.com>',
        ...(path === 'threaded' ? { inReplyTo: '<parent@example.com>' } : {}),
      });

      expect(res).toEqual({
        conversationId: winnerConvId,
        messageId: 'msg-winner',
        assigneeUserId: 'user-alice',
        deduplicated: true,
      });
    }

    // Unrelated database errors must still propagate.
    const errState: MockState = {
      credentials: [],
      members: [],
      contacts: [],
      conversations: [],
      messages: [],
      onInsertMessage: () => {
        throw Object.assign(new Error('other unique failure'), {
          code: '23505',
          constraint_name: 'some_other_unique_index',
        });
      },
    };
    await expect(
      ingestInboundEmail(sqlDouble(errState), {
        organizationId: 'org-1',
        from: { address: 'client@example.com' },
        to: 'alice@acme.test',
        subject: 'Error',
        text: 'Hello',
        messageId: '<err@example.com>',
      }),
    ).rejects.toThrow('other unique failure');
  });

  it('prefers exact mailbox match over default same-domain credential when credentialId is omitted', async () => {
    const state: MockState = {
      credentials: [
        {
          id: 'cred-a',
          orgId: 'org-1',
          connectorSlug: 'imap-smtp',
          status: 'active',
          config: {
            fromAddress: 'a@acme.test',
            sendingDomain: 'acme.test',
          },
        },
        {
          id: 'cred-b',
          orgId: 'org-1',
          connectorSlug: 'imap-smtp',
          status: 'active',
          config: {
            fromAddress: 'b@acme.test',
            sendingDomain: 'acme.test',
          },
        },
      ],
      members: [],
      contacts: [],
      conversations: [],
      messages: [],
    };
    const sql = sqlDouble(state);

    await ingestInboundEmail(sql, {
      organizationId: 'org-1',
      from: { address: 'client@example.com' },
      to: 'B@Acme.Test',
      subject: 'To mailbox B',
      text: 'Hello B',
      messageId: '<to-b@example.com>',
    });

    expect(state.messages[0]?.credentialId).toBe('cred-b');
  });

  it('does not overwrite a concurrent spam status transition when reopening a closed thread', async () => {
    const state: MockState = {
      credentials: [],
      members: [],
      contacts: [],
      conversations: [
        {
          id: 'conv-closed',
          orgId: 'org-1',
          assigneeUserId: 'user-alice',
          externalMessageId: 'orig@example.com',
          status: 'closed',
          lastMessageAt: 1000,
          connectorName: 'imap-smtp',
          metadata: null,
        },
      ],
      messages: [
        {
          id: 'msg-orig',
          orgId: 'org-1',
          conversationId: 'conv-closed',
          externalMessageId: 'orig@example.com',
        },
      ],
      onBeforeReopenUpdate: () => {
        // Simulate a concurrent transaction committing status = 'spam'
        // after SELECT status read 'closed' and before UPDATE runs.
        const conv = state.conversations[0];
        if (conv) conv.status = 'spam';
      },
    };
    const sql = sqlDouble(state);

    await ingestInboundEmail(sql, {
      organizationId: 'org-1',
      from: { address: 'partner@external.org' },
      to: 'alice@acme.test',
      subject: 'Re: Closed thread',
      text: 'Reply',
      messageId: '<reply-race@external.org>',
      inReplyTo: '<orig@example.com>',
    });

    expect(state.conversations[0]?.status).toBe('spam');
  });
});
