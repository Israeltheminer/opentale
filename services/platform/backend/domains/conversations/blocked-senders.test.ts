/**
 * Org From-address blocks written by Mark as spam and read at create.
 */

import type { TransactionSql } from 'postgres';
import { describe, expect, it } from 'vitest';

import {
  blockSender,
  customerEmailForSenderBlock,
  isSenderBlocked,
  normalizeBlockedSenderEmail,
  resolveConversationCreateStatus,
  syncSenderBlockForStatusFlip,
  unblockSender,
} from './blocked-senders.ts';

const ORG = 'org_1';

interface Statement {
  text: string;
  values: unknown[];
}

function txDouble(opts: { blocked?: string[]; contactEmail?: string | null }) {
  const statements: Statement[] = [];
  const blocked = new Set(
    (opts.blocked ?? []).map((e) => e.trim().toLowerCase()),
  );
  const tag = (
    strings: TemplateStringsArray,
    ...values: unknown[]
  ): Promise<unknown[]> => {
    const text = strings.join('?').replace(/\s+/g, ' ').trim();
    statements.push({ text, values });
    if (text.startsWith('SELECT email FROM app.conversation_blocked_senders')) {
      const email = typeof values[1] === 'string' ? values[1] : '';
      return Promise.resolve(blocked.has(email) ? [{ email }] : []);
    }
    if (text.startsWith('SELECT email FROM app.contacts')) {
      return Promise.resolve(
        opts.contactEmail === undefined ? [] : [{ email: opts.contactEmail }],
      );
    }
    if (text.startsWith('INSERT INTO app.conversation_blocked_senders')) {
      const email = typeof values[1] === 'string' ? values[1] : '';
      blocked.add(email);
      return Promise.resolve([]);
    }
    if (text.startsWith('DELETE FROM app.conversation_blocked_senders')) {
      const email = typeof values[1] === 'string' ? values[1] : '';
      blocked.delete(email);
      return Promise.resolve([]);
    }
    return Promise.resolve([]);
  };
  const tx = Object.assign(tag, {
    unsafe: (text: string) => text,
    json: (value: unknown) => value,
  });
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test double
  return {
    tx: tx as unknown as TransactionSql,
    statements,
    blocked,
  };
}

describe('normalizeBlockedSenderEmail', () => {
  it('lowercases and trims; blanks are nothing', () => {
    expect(normalizeBlockedSenderEmail('  Alice@Ex.COM ')).toBe('alice@ex.com');
    expect(normalizeBlockedSenderEmail('')).toBeUndefined();
    expect(normalizeBlockedSenderEmail('   ')).toBeUndefined();
    expect(normalizeBlockedSenderEmail(null)).toBeUndefined();
  });
});

describe('customerEmailForSenderBlock', () => {
  it('reads From on inbound and To on outbound', async () => {
    const { tx } = txDouble({});
    await expect(
      customerEmailForSenderBlock(tx, {
        organizationId: ORG,
        metadata: { from: [{ address: 'Alice@Ex.COM' }] },
        direction: 'inbound',
        contactId: null,
      }),
    ).resolves.toBe('alice@ex.com');
    await expect(
      customerEmailForSenderBlock(tx, {
        organizationId: ORG,
        metadata: {
          from: [{ address: 'us@door.test' }],
          to: [{ address: 'Cust@Ex.COM' }],
        },
        direction: 'outbound',
        contactId: null,
      }),
    ).resolves.toBe('cust@ex.com');
  });

  it('falls back to the linked contact email', async () => {
    const { tx, statements } = txDouble({ contactEmail: 'From@Contact.Test' });
    await expect(
      customerEmailForSenderBlock(tx, {
        organizationId: ORG,
        metadata: null,
        direction: 'inbound',
        contactId: 'ct_1',
      }),
    ).resolves.toBe('from@contact.test');
    expect(statements[0]?.values).toEqual(['ct_1', ORG]);
  });
});

describe('block / unblock / isSenderBlocked', () => {
  it('upserts and matches case-insensitively; unblock removes', async () => {
    const { tx, statements, blocked } = txDouble({});
    await blockSender(tx, {
      organizationId: ORG,
      email: 'Junk@Spam.Example',
      blockedBy: 'user_a',
      blockedAtMs: 1,
      sourceConversationId: 'c1',
    });
    expect(blocked.has('junk@spam.example')).toBe(true);
    const insert = statements.find((s) => s.text.startsWith('INSERT'));
    expect(insert?.values).toEqual([
      ORG,
      'junk@spam.example',
      'user_a',
      1,
      'c1',
    ]);
    expect(insert?.text).toContain('ON CONFLICT (org_id, email) DO UPDATE');

    await expect(isSenderBlocked(tx, ORG, 'JUNK@spam.example')).resolves.toBe(
      true,
    );
    await expect(isSenderBlocked(tx, ORG, 'other@ex.com')).resolves.toBe(false);

    await unblockSender(tx, ORG, 'Junk@Spam.Example');
    expect(blocked.has('junk@spam.example')).toBe(false);
  });
});

describe('syncSenderBlockForStatusFlip [CONV-R15]', () => {
  it('blocks on enter spam and unblocks on leave', async () => {
    const { tx, blocked } = txDouble({});
    const meta = { from: [{ address: 'Alice@Ex.COM' }] };
    await syncSenderBlockForStatusFlip(tx, {
      organizationId: ORG,
      conversationId: 'c1',
      from: 'open',
      to: 'spam',
      metadata: meta,
      direction: 'inbound',
      contactId: null,
      actorUserId: 'user_a',
      now: 10,
    });
    expect(blocked.has('alice@ex.com')).toBe(true);

    await syncSenderBlockForStatusFlip(tx, {
      organizationId: ORG,
      conversationId: 'c1',
      from: 'spam',
      to: 'open',
      metadata: meta,
      direction: 'inbound',
      contactId: null,
      actorUserId: 'user_a',
      now: 20,
    });
    expect(blocked.has('alice@ex.com')).toBe(false);
  });

  it('no-ops when the flip is not about spam or there is no From', async () => {
    const { tx, statements } = txDouble({});
    await syncSenderBlockForStatusFlip(tx, {
      organizationId: ORG,
      conversationId: 'c1',
      from: 'open',
      to: 'closed',
      metadata: { from: [{ address: 'a@b.c' }] },
      direction: 'inbound',
      contactId: null,
      actorUserId: 'user_a',
      now: 1,
    });
    expect(statements).toHaveLength(0);

    await syncSenderBlockForStatusFlip(tx, {
      organizationId: ORG,
      conversationId: 'c1',
      from: 'open',
      to: 'spam',
      metadata: {},
      direction: 'inbound',
      contactId: null,
      actorUserId: 'user_a',
      now: 1,
    });
    expect(
      statements.some((s) => s.text.includes('conversation_blocked_senders')),
    ).toBe(false);
  });
});

describe('resolveConversationCreateStatus [CONV-R15]', () => {
  it('keeps an explicit status', async () => {
    const { tx } = txDouble({ blocked: ['alice@ex.com'] });
    await expect(
      resolveConversationCreateStatus(tx, {
        organizationId: ORG,
        status: 'open',
        direction: 'inbound',
        metadata: { from: [{ address: 'alice@ex.com' }] },
      }),
    ).resolves.toBe('open');
  });

  it('defaults a blocked inbound From to spam', async () => {
    const { tx } = txDouble({ blocked: ['alice@ex.com'] });
    await expect(
      resolveConversationCreateStatus(tx, {
        organizationId: ORG,
        direction: 'inbound',
        metadata: { from: [{ address: 'Alice@Ex.COM' }] },
      }),
    ).resolves.toBe('spam');
  });

  it('defaults an unblocked or outbound create to open', async () => {
    const { tx } = txDouble({ blocked: ['alice@ex.com'] });
    await expect(
      resolveConversationCreateStatus(tx, {
        organizationId: ORG,
        direction: 'inbound',
        metadata: { from: [{ address: 'other@ex.com' }] },
      }),
    ).resolves.toBe('open');
    await expect(
      resolveConversationCreateStatus(tx, {
        organizationId: ORG,
        direction: 'outbound',
        metadata: { to: [{ address: 'alice@ex.com' }] },
      }),
    ).resolves.toBe('open');
    await expect(
      resolveConversationCreateStatus(tx, { organizationId: ORG }),
    ).resolves.toBe('open');
  });
});
