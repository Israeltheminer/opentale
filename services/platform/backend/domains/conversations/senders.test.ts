/**
 * Org verified email senders registry, DNS verification, user sender matching,
 * and outbound anti-spoofing enforcement.
 */

import type { Sql } from 'postgres';
import { describe, expect, it } from 'vitest';

import {
  assertSenderAllowed,
  createEmailSender,
  deleteEmailSender,
  loadVerifiedSendersForCredential,
  resolveAvailableSendersForUser,
  verifyEmailSender,
  type EmailSenderKind,
  type EmailSenderScope,
  type EmailSenderVerificationStatus,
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

interface StoredSender {
  id: string;
  orgId: string;
  credentialId: string;
  kind: EmailSenderKind;
  value: string;
  displayName: string | null;
  scope: EmailSenderScope;
  ownerUserId: string | null;
  verificationStatus: EmailSenderVerificationStatus;
  verificationError: string | null;
  verifiedAtMs: number | null;
  createdBy: string;
  createdAtMs: number;
  updatedAtMs: number;
}

function sqlDouble(opts: {
  credentials: StoredCredential[];
  senders?: StoredSender[];
}) {
  const senders: StoredSender[] = [...(opts.senders ?? [])];

  const toRow = (s: StoredSender) => {
    const cred = opts.credentials.find(
      (c) => c.id === s.credentialId && c.orgId === s.orgId,
    );
    return {
      ...s,
      organizationId: s.orgId,
      credentialName: cred?.name ?? null,
      credentialFromAddress:
        typeof cred?.config?.fromAddress === 'string'
          ? cred.config.fromAddress
          : null,
    };
  };

  const tag = (
    strings: TemplateStringsArray,
    ...values: unknown[]
  ): Promise<unknown[]> => {
    const text = strings.join('?').replace(/\s+/g, ' ').trim();

    if (
      text.startsWith(
        'SELECT id, connector_slug AS "connectorSlug" FROM app.connector_credentials',
      )
    ) {
      const [id, orgId] = values;
      return Promise.resolve(
        opts.credentials.filter(
          (c) =>
            c.id === id &&
            c.orgId === orgId &&
            c.status === 'active' &&
            c.connectorSlug === 'imap-smtp',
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
        opts.credentials.filter(
          (c) =>
            c.orgId === orgId &&
            c.status === 'active' &&
            slugs.includes(c.connectorSlug),
        ),
      );
    }

    if (text.startsWith('INSERT INTO app.email_senders')) {
      const [
        id,
        orgId,
        credentialId,
        kind,
        value,
        displayName,
        scope,
        ownerUserId,
        createdBy,
        createdAtMs,
        updatedAtMs,
      ] = values;
      const duplicate = senders.some(
        (s) => s.orgId === orgId && s.kind === kind && s.value === value,
      );
      if (duplicate) {
        return Promise.reject(
          Object.assign(new Error('duplicate'), { code: '23505' }),
        );
      }
      senders.push({
        id: String(id),
        orgId: String(orgId),
        credentialId: String(credentialId),
        kind: kind as EmailSenderKind,
        value: String(value),
        displayName: typeof displayName === 'string' ? displayName : null,
        scope: scope as EmailSenderScope,
        ownerUserId: typeof ownerUserId === 'string' ? ownerUserId : null,
        verificationStatus: 'pending',
        verificationError: null,
        verifiedAtMs: null,
        createdBy: String(createdBy),
        createdAtMs: Number(createdAtMs),
        updatedAtMs: Number(updatedAtMs),
      });
      return Promise.resolve([]);
    }

    if (
      text.startsWith(
        'SELECT id, credential_id AS "credentialId", kind, value FROM app.email_senders',
      )
    ) {
      const [id, orgId] = values;
      return Promise.resolve(
        senders.filter((s) => s.id === id && s.orgId === orgId),
      );
    }

    if (text.startsWith('SELECT kind, value FROM app.email_senders')) {
      const [orgId, credentialId] = values;
      return Promise.resolve(
        senders
          .filter(
            (s) =>
              s.orgId === orgId &&
              s.credentialId === credentialId &&
              s.verificationStatus === 'verified',
          )
          .map((s) => ({ kind: s.kind, value: s.value })),
      );
    }

    if (
      text.startsWith(
        'SELECT id, credential_id AS "credentialId", kind, value, display_name AS "displayName"',
      )
    ) {
      if (text.includes('AND credential_id = ?')) {
        const [orgId, credentialId] = values;
        return Promise.resolve(
          senders.filter(
            (s) =>
              s.orgId === orgId &&
              s.credentialId === credentialId &&
              s.verificationStatus === 'verified',
          ),
        );
      }
      const [orgId] = values;
      return Promise.resolve(
        senders.filter(
          (s) => s.orgId === orgId && s.verificationStatus === 'verified',
        ),
      );
    }

    if (text.includes('FROM app.email_senders s')) {
      if (text.includes('WHERE s.id = ? AND s.org_id = ?')) {
        const [, id, orgId] = values;
        return Promise.resolve(
          senders.filter((s) => s.id === id && s.orgId === orgId).map(toRow),
        );
      }
      const [, orgId] = values;
      return Promise.resolve(
        senders.filter((s) => s.orgId === orgId).map(toRow),
      );
    }

    if (text.startsWith('UPDATE app.email_senders')) {
      const [status, error, verifiedAtMs, updatedAtMs, id, orgId] = values;
      const row = senders.find((s) => s.id === id && s.orgId === orgId);
      if (row) {
        row.verificationStatus = status as EmailSenderVerificationStatus;
        row.verificationError = typeof error === 'string' ? error : null;
        row.verifiedAtMs =
          typeof verifiedAtMs === 'number' ? verifiedAtMs : null;
        row.updatedAtMs = Number(updatedAtMs);
      }
      return Promise.resolve([]);
    }

    if (text.startsWith('DELETE FROM app.email_senders')) {
      const [id, orgId] = values;
      const idx = senders.findIndex((s) => s.id === id && s.orgId === orgId);
      if (idx === -1) return Promise.resolve([]);
      const [removed] = senders.splice(idx, 1);
      return Promise.resolve([{ id: removed.id }]);
    }

    return Promise.resolve([]);
  };

  const sql = Object.assign(tag, {
    unsafe: (text: string) => text,
    json: (value: unknown) => value,
  });
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test double
  return { sql: sql as unknown as Sql, senders };
}

const SMTP_CRED: StoredCredential = {
  id: 'cred-smtp',
  orgId: 'org-1',
  connectorSlug: 'imap-smtp',
  name: 'Resend Relay',
  status: 'active',
  isDefault: true,
  config: { fromAddress: 'hello@support.activ.ng' },
};

describe('email senders registry & authorization', () => {
  it('allows a member to send from their own email and shared addresses when domain/address are verified [CONV-R25]', async () => {
    const { sql } = sqlDouble({
      credentials: [SMTP_CRED],
      senders: [
        {
          id: 's-domain',
          orgId: 'org-1',
          credentialId: 'cred-smtp',
          kind: 'domain',
          value: 'activ.ng',
          displayName: null,
          scope: 'org',
          ownerUserId: null,
          verificationStatus: 'verified',
          verificationError: null,
          verifiedAtMs: 1_000,
          createdBy: 'u-israel',
          createdAtMs: 1_000,
          updatedAtMs: 1_000,
        },
        {
          id: 's-admin',
          orgId: 'org-1',
          credentialId: 'cred-smtp',
          kind: 'address',
          value: 'admin@activ.ng',
          displayName: 'Activ Admin',
          scope: 'org',
          ownerUserId: null,
          verificationStatus: 'verified',
          verificationError: null,
          verifiedAtMs: 1_000,
          createdBy: 'u-israel',
          createdAtMs: 1_000,
          updatedAtMs: 1_000,
        },
      ],
    });

    const israelSenders = await resolveAvailableSendersForUser(sql, {
      organizationId: 'org-1',
      userId: 'u-israel',
      userEmail: 'IsraelIyanda@activ.ng',
    });
    expect(israelSenders.map((s) => [s.kind, s.address])).toEqual([
      ['user', 'israeliyanda@activ.ng'],
      ['shared', 'admin@activ.ng'],
      ['mailbox', 'hello@support.activ.ng'],
    ]);

    await expect(
      assertSenderAllowed(sql, {
        organizationId: 'org-1',
        userId: 'u-israel',
        userEmail: 'israeliyanda@activ.ng',
        credentialId: 'cred-smtp',
        connectorName: 'imap-smtp',
        from: 'israeliyanda@activ.ng',
      }),
    ).resolves.toBeUndefined();

    await expect(
      assertSenderAllowed(sql, {
        organizationId: 'org-1',
        userId: 'u-israel',
        userEmail: 'israeliyanda@activ.ng',
        credentialId: 'cred-smtp',
        connectorName: 'imap-smtp',
        from: 'admin@activ.ng',
      }),
    ).resolves.toBeUndefined();

    await expect(
      assertSenderAllowed(sql, {
        organizationId: 'org-1',
        userId: 'u-israel',
        userEmail: 'israeliyanda@activ.ng',
        credentialId: 'cred-smtp',
        connectorName: 'imap-smtp',
        from: 'favourdowolemi@activ.ng',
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
        credentialId: 'cred-smtp',
        connectorName: 'imap-smtp',
        from: 'sam@gmail.com',
      }),
    ).rejects.toMatchObject({ code: 'sender_not_allowed', status: 403 });
  });

  it('creates, verifies via SPF DNS, loads allowlist, and deletes senders', async () => {
    const { sql } = sqlDouble({ credentials: [SMTP_CRED] });

    const created = await createEmailSender(sql, {
      organizationId: 'org-1',
      credentialId: 'cred-smtp',
      kind: 'domain',
      value: 'Activ.NG',
      createdBy: 'u-admin',
    });
    expect(created.value).toBe('activ.ng');
    expect(created.verificationStatus).toBe('pending');

    const failed = await verifyEmailSender(sql, 'org-1', created.id, {
      resolveTxt: async () => [],
    });
    expect(failed.verificationStatus).toBe('failed');
    expect(failed.verificationError).toContain('v=spf1');

    const verified = await verifyEmailSender(sql, 'org-1', created.id, {
      resolveTxt: async (host) =>
        host === 'send.activ.ng' ? [['v=spf1 include:amazonses.com ~all']] : [],
    });
    expect(verified.verificationStatus).toBe('verified');

    const allowlist = await loadVerifiedSendersForCredential(sql, {
      organizationId: 'org-1',
      credentialId: 'cred-smtp',
    });
    expect(allowlist).toEqual({ domains: ['activ.ng'], addresses: [] });

    await deleteEmailSender(sql, 'org-1', created.id);
    const afterDelete = await loadVerifiedSendersForCredential(sql, {
      organizationId: 'org-1',
      credentialId: 'cred-smtp',
    });
    expect(afterDelete).toEqual({ domains: [], addresses: [] });
  });

  it('rejects public email domains when registering senders', async () => {
    const { sql } = sqlDouble({ credentials: [SMTP_CRED] });

    await expect(
      createEmailSender(sql, {
        organizationId: 'org-1',
        credentialId: 'cred-smtp',
        kind: 'domain',
        value: 'gmail.com',
        createdBy: 'u-admin',
      }),
    ).rejects.toMatchObject({ code: 'public_email_domain', status: 400 });
  });

  it('assigns a personal @activ.ng sender address to a Gmail-authenticated member while blocking teammates from spoofing it', async () => {
    const { sql } = sqlDouble({
      credentials: [SMTP_CRED],
      senders: [
        {
          id: 's-admin',
          orgId: 'org-1',
          credentialId: 'cred-smtp',
          kind: 'address',
          value: 'admin@activ.ng',
          displayName: 'Activ Admin',
          scope: 'org',
          ownerUserId: null,
          verificationStatus: 'verified',
          verificationError: null,
          verifiedAtMs: 1_000,
          createdBy: 'u-israel',
          createdAtMs: 1_000,
          updatedAtMs: 1_000,
        },
        {
          id: 's-favour',
          orgId: 'org-1',
          credentialId: 'cred-smtp',
          kind: 'address',
          value: 'favourdowolemi@activ.ng',
          displayName: null,
          scope: 'self',
          ownerUserId: 'user-favour',
          verificationStatus: 'verified',
          verificationError: null,
          verifiedAtMs: 1_000,
          createdBy: 'u-israel',
          createdAtMs: 1_000,
          updatedAtMs: 1_000,
        },
      ],
    });

    const favourSenders = await resolveAvailableSendersForUser(sql, {
      organizationId: 'org-1',
      userId: 'user-favour',
      userEmail: 'favourdowolemi@gmail.com',
    });
    expect(favourSenders.map((s) => [s.kind, s.address])).toEqual([
      ['user', 'favourdowolemi@activ.ng'],
      ['shared', 'admin@activ.ng'],
      ['mailbox', 'hello@support.activ.ng'],
    ]);

    await expect(
      assertSenderAllowed(sql, {
        organizationId: 'org-1',
        userId: 'user-favour',
        userEmail: 'favourdowolemi@gmail.com',
        credentialId: 'cred-smtp',
        connectorName: 'imap-smtp',
        from: 'favourdowolemi@activ.ng',
      }),
    ).resolves.toBeUndefined();

    const israelSenders = await resolveAvailableSendersForUser(sql, {
      organizationId: 'org-1',
      userId: 'user-israel',
      userEmail: 'israeliyanda5@gmail.com',
    });
    expect(israelSenders.map((s) => [s.kind, s.address])).toEqual([
      ['shared', 'admin@activ.ng'],
      ['mailbox', 'hello@support.activ.ng'],
    ]);

    await expect(
      assertSenderAllowed(sql, {
        organizationId: 'org-1',
        userId: 'user-israel',
        userEmail: 'israeliyanda5@gmail.com',
        credentialId: 'cred-smtp',
        connectorName: 'imap-smtp',
        from: 'favourdowolemi@activ.ng',
      }),
    ).rejects.toMatchObject({ code: 'sender_not_allowed', status: 403 });
  });
});
