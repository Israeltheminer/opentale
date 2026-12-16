/**
 * Outbound personal sender resolution and anti-spoofing enforcement based on
 * active `connector_credentials` (`sendingDomain` / `fromAddress`).
 */

import type { Sql } from 'postgres';
import { describe, expect, it } from 'vitest';

import {
  assertSenderAllowed,
  configuredSendingDomain,
  loadVerifiedSendersForCredential,
  resolveAvailableSendersForUser,
} from './senders.ts';

interface StoredCredential {
  id: string;
  orgId: string;
  connectorSlug: string;
  name: string;
  status: string;
  isDefault: boolean;
  config: Record<string, string | number | boolean> | null;
}

function sqlDouble(credentials: StoredCredential[]) {
  const tag = (
    strings: TemplateStringsArray,
    ...values: unknown[]
  ): Promise<unknown[]> => {
    const text = strings.join('?').replace(/\s+/g, ' ').trim();

    if (text.startsWith('SELECT config FROM app.connector_credentials')) {
      const [id, orgId] = values;
      return Promise.resolve(
        credentials.filter(
          (c) => c.id === id && c.orgId === orgId && c.status === 'active',
        ),
      );
    }

    if (
      text.startsWith(
        'SELECT id, connector_slug AS "connectorSlug", name, is_default AS "isDefault", config',
      )
    ) {
      const [orgId, second] = values;
      const slugs = Array.isArray(second) ? second : [second];
      return Promise.resolve(
        credentials.filter(
          (c) =>
            c.orgId === orgId &&
            c.status === 'active' &&
            slugs.includes(c.connectorSlug),
        ),
      );
    }

    return Promise.resolve([]);
  };

  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test double
  return sqlDoubleTag(tag);
}

function sqlDoubleTag(
  tag: (
    strings: TemplateStringsArray,
    ...values: unknown[]
  ) => Promise<unknown[]>,
): Sql {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test double
  return tag as unknown as Sql;
}

const RESEND_PERSONAL_CRED: StoredCredential = {
  id: 'cred-acme',
  orgId: 'org-1',
  connectorSlug: 'imap-smtp',
  name: 'Acme Mail (SMTP)',
  status: 'active',
  isDefault: false,
  config: {
    smtpHost: 'smtp.resend.com',
    smtpPort: 587,
    sendingDomain: 'Acme.TEST',
  },
};

const SUPPORT_CRED: StoredCredential = {
  id: 'cred-support',
  orgId: 'org-1',
  connectorSlug: 'imap-smtp',
  name: 'General Support',
  status: 'active',
  isDefault: true,
  config: { fromAddress: 'hello@support.acme.test' },
};

describe('personal email senders & anti-spoofing [CONV-R25]', () => {
  it('resolves a member own @acme.test sender alongside shared mailboxes and rejects teammate spoofing', async () => {
    const sql = sqlDouble([SUPPORT_CRED, RESEND_PERSONAL_CRED]);

    const aliceSenders = await resolveAvailableSendersForUser(sql, {
      organizationId: 'org-1',
      userId: 'u-alice',
      userEmail: 'Alice@acme.test',
    });
    expect(
      aliceSenders.map((s) => [s.kind, s.credentialId, s.address]),
    ).toEqual([
      ['user', 'cred-acme', 'alice@acme.test'],
      ['mailbox', 'cred-support', 'hello@support.acme.test'],
    ]);

    await expect(
      assertSenderAllowed(sql, {
        organizationId: 'org-1',
        userId: 'u-alice',
        userEmail: 'alice@acme.test',
        credentialId: 'cred-acme',
        connectorName: 'imap-smtp',
        from: 'alice@acme.test',
      }),
    ).resolves.toBeUndefined();

    await expect(
      assertSenderAllowed(sql, {
        organizationId: 'org-1',
        userId: 'u-alice',
        userEmail: 'alice@acme.test',
        credentialId: 'cred-acme',
        connectorName: 'imap-smtp',
        from: 'bob@acme.test',
      }),
    ).rejects.toMatchObject({ code: 'sender_not_allowed', status: 403 });

    const samSenders = await resolveAvailableSendersForUser(sql, {
      organizationId: 'org-1',
      userId: 'u-sam',
      userEmail: 'sam@gmail.com',
    });
    expect(samSenders.some((s) => s.kind === 'user')).toBe(false);

    await expect(
      assertSenderAllowed(sql, {
        organizationId: 'org-1',
        userId: 'u-sam',
        userEmail: 'sam@gmail.com',
        credentialId: 'cred-acme',
        connectorName: 'imap-smtp',
        from: 'sam@gmail.com',
      }),
    ).rejects.toMatchObject({ code: 'sender_not_allowed', status: 403 });
  });

  it('loads native VerifiedSenderAllowlist from credential sendingDomain and rejects public domains', async () => {
    const sql = sqlDouble([
      RESEND_PERSONAL_CRED,
      {
        id: 'cred-gmail',
        orgId: 'org-1',
        connectorSlug: 'imap-smtp',
        name: 'Gmail',
        status: 'active',
        isDefault: false,
        config: { sendingDomain: 'gmail.com', fromAddress: 'desk@gmail.com' },
      },
    ]);

    await expect(
      loadVerifiedSendersForCredential(sql, {
        organizationId: 'org-1',
        credentialId: 'cred-acme',
      }),
    ).resolves.toEqual({ domains: ['acme.test'], addresses: [] });

    await expect(
      loadVerifiedSendersForCredential(sql, {
        organizationId: 'org-1',
        credentialId: 'cred-gmail',
      }),
    ).resolves.toEqual({ domains: [], addresses: [] });

    expect(
      configuredSendingDomain({ sendingDomain: 'gmail.com' }),
    ).toBeUndefined();
    expect(configuredSendingDomain({ sendingDomain: 'Acme.TEST' })).toBe(
      'acme.test',
    );
  });

  it('exposes sendingDomain on mailbox senders when configured alongside fromAddress', async () => {
    const sql = sqlDouble([
      {
        id: 'cred-both',
        orgId: 'org-1',
        connectorSlug: 'imap-smtp',
        name: 'Team Support',
        status: 'active',
        isDefault: true,
        config: {
          sendingDomain: 'Acme.TEST',
          fromAddress: 'support@acme.test',
        },
      },
    ]);

    const senders = await resolveAvailableSendersForUser(sql, {
      organizationId: 'org-1',
      userId: 'u-alice',
      userEmail: 'alice@acme.test',
    });
    expect(senders).toEqual([
      expect.objectContaining({
        kind: 'user',
        credentialId: 'cred-both',
        address: 'alice@acme.test',
      }),
      expect.objectContaining({
        kind: 'mailbox',
        credentialId: 'cred-both',
        address: 'support@acme.test',
        sendingDomain: 'acme.test',
      }),
    ]);
  });
});
