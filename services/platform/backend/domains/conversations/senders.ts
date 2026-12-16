import { randomUUID } from 'node:crypto';
import { resolveTxt as defaultResolveTxt } from 'node:dns/promises';

import type { Sql } from 'postgres';

import {
  emailDomain,
  isPublicEmailDomain,
  sameMailboxAliasDomain,
  type VerifiedSenderAllowlist,
} from '../../../lib/shared/conversations/reply-from.ts';
import { looksLikeEmailAddress } from '../../../lib/shared/utils/email-address.ts';
import { storedImapFromAddress } from '../../core/connector_credentials/imap_from_address.ts';
import { isUniqueViolation } from '../../db/sql.ts';
import { ConversationError } from './service.ts';

export type EmailSenderKind = 'domain' | 'address';
export type EmailSenderScope = 'org' | 'self';
export type EmailSenderVerificationStatus = 'pending' | 'verified' | 'failed';

export interface EmailSenderRow {
  id: string;
  organizationId: string;
  credentialId: string;
  credentialName: string | null;
  credentialFromAddress: string | null;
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

export interface AvailableEmailSender {
  address: string;
  displayName?: string;
  credentialId: string;
  connectorSlug: string;
  kind: 'user' | 'shared' | 'mailbox';
  label: string;
}

export interface EmailSenderDnsResolver {
  resolveTxt: (hostname: string) => Promise<string[][]>;
}

const DOMAIN_PATTERN =
  /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

const EMAIL_CONNECTOR_SLUGS = ['imap-smtp', 'gmail', 'outlook'] as const;

const SENDER_SELECT = `
  s.id,
  s.org_id AS "organizationId",
  s.credential_id AS "credentialId",
  c.name AS "credentialName",
  c.config->>'fromAddress' AS "credentialFromAddress",
  s.kind,
  s.value,
  s.display_name AS "displayName",
  s.scope,
  s.owner_user_id AS "ownerUserId",
  s.verification_status AS "verificationStatus",
  s.verification_error AS "verificationError",
  s.verified_at_ms::float8 AS "verifiedAtMs",
  s.created_by AS "createdBy",
  s.created_at_ms::float8 AS "createdAtMs",
  s.updated_at_ms::float8 AS "updatedAtMs"
`;

function normalizeValue(value: string): string {
  return value.trim().toLowerCase();
}

function validateSenderValue(kind: EmailSenderKind, rawValue: string): string {
  const value = normalizeValue(rawValue);
  if (kind === 'domain') {
    if (!DOMAIN_PATTERN.test(value)) {
      throw new ConversationError(
        'invalid_sender_domain',
        'Enter a valid domain name such as activ.ng',
        400,
      );
    }
    if (isPublicEmailDomain(value)) {
      throw new ConversationError(
        'public_email_domain',
        'Public email providers cannot be registered as an organization sending domain',
        400,
      );
    }
    return value;
  }

  if (!looksLikeEmailAddress(value)) {
    throw new ConversationError(
      'invalid_sender_address',
      'Enter a valid email address',
      400,
    );
  }
  const domain = emailDomain(value);
  if (isPublicEmailDomain(domain)) {
    throw new ConversationError(
      'public_email_domain',
      'Public email addresses cannot be registered as verified organization senders',
      400,
    );
  }
  return value;
}

async function assertSmtpCredential(
  sql: Sql,
  organizationId: string,
  credentialId: string,
): Promise<{ id: string; connectorSlug: string }> {
  const rows = await sql<{ id: string; connectorSlug: string }[]>`
    SELECT id, connector_slug AS "connectorSlug"
    FROM app.connector_credentials
    WHERE id = ${credentialId}
      AND org_id = ${organizationId}
      AND status = 'active'
      AND connector_slug = 'imap-smtp'
    LIMIT 1
  `;
  const row = rows[0];
  if (!row) {
    throw new ConversationError(
      'credential_not_found',
      'Select an active IMAP / SMTP mailbox credential for outbound delivery',
      400,
    );
  }
  return row;
}

export async function listEmailSenders(
  sql: Sql,
  organizationId: string,
): Promise<EmailSenderRow[]> {
  return sql<EmailSenderRow[]>`
    SELECT ${sql.unsafe(SENDER_SELECT)}
    FROM app.email_senders s
    LEFT JOIN app.connector_credentials c
      ON c.id = s.credential_id AND c.org_id = s.org_id
    WHERE s.org_id = ${organizationId}
    ORDER BY s.kind ASC, s.value ASC
  `;
}

export async function createEmailSender(
  sql: Sql,
  args: {
    organizationId: string;
    credentialId: string;
    kind: EmailSenderKind;
    value: string;
    displayName?: string;
    scope?: EmailSenderScope;
    ownerUserId?: string;
    createdBy: string;
  },
): Promise<EmailSenderRow> {
  const value = validateSenderValue(args.kind, args.value);
  await assertSmtpCredential(sql, args.organizationId, args.credentialId);

  const now = Date.now();
  const id = randomUUID();
  const scope: EmailSenderScope =
    args.kind === 'domain' ? 'org' : (args.scope ?? 'org');
  const displayName = args.displayName?.trim() || null;
  const ownerUserId = args.ownerUserId?.trim() || null;

  try {
    await sql`
      INSERT INTO app.email_senders (
        id, org_id, credential_id, kind, value, display_name,
        scope, owner_user_id, verification_status,
        created_by, created_at_ms, updated_at_ms
      ) VALUES (
        ${id}, ${args.organizationId}, ${args.credentialId}, ${args.kind},
        ${value}, ${displayName}, ${scope}, ${ownerUserId}, 'pending',
        ${args.createdBy}, ${now}, ${now}
      )
    `;
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ConversationError(
        'email_sender_exists',
        `This ${args.kind} is already registered for this organization`,
        409,
      );
    }
    throw error;
  }

  const rows = await sql<EmailSenderRow[]>`
    SELECT ${sql.unsafe(SENDER_SELECT)}
    FROM app.email_senders s
    LEFT JOIN app.connector_credentials c
      ON c.id = s.credential_id AND c.org_id = s.org_id
    WHERE s.id = ${id} AND s.org_id = ${args.organizationId}
    LIMIT 1
  `;
  const created = rows[0];
  if (!created) {
    throw new ConversationError(
      'email_sender_not_found',
      'Email sender not found after creation',
      404,
    );
  }
  return created;
}

async function readTxtRecords(
  resolveTxt: (hostname: string) => Promise<string[][]>,
  hostname: string,
): Promise<string[]> {
  try {
    const records = await resolveTxt(hostname);
    return records.map((chunks) => chunks.join(''));
  } catch {
    return [];
  }
}

export async function verifyEmailSender(
  sql: Sql,
  organizationId: string,
  senderId: string,
  deps?: Partial<EmailSenderDnsResolver>,
): Promise<EmailSenderRow> {
  const existing = await sql<
    {
      id: string;
      credentialId: string;
      kind: EmailSenderKind;
      value: string;
    }[]
  >`
    SELECT id, credential_id AS "credentialId", kind, value
    FROM app.email_senders
    WHERE id = ${senderId} AND org_id = ${organizationId}
    LIMIT 1
  `;
  const row = existing[0];
  if (!row) {
    throw new ConversationError(
      'email_sender_not_found',
      'Email sender not found',
      404,
    );
  }

  await assertSmtpCredential(sql, organizationId, row.credentialId);

  const resolveTxt = deps?.resolveTxt ?? defaultResolveTxt;
  const domain = row.kind === 'domain' ? row.value : emailDomain(row.value);
  const [apexTxt, resendSendTxt] = await Promise.all([
    readTxtRecords(resolveTxt, domain),
    readTxtRecords(resolveTxt, `send.${domain}`),
  ]);

  const hasSpf = [...apexTxt, ...resendSendTxt].some((record) =>
    record.toLowerCase().includes('v=spf1'),
  );

  const now = Date.now();
  const verificationStatus: EmailSenderVerificationStatus = hasSpf
    ? 'verified'
    : 'failed';
  const verificationError = hasSpf
    ? null
    : `No SPF TXT record (v=spf1) found on ${domain} or send.${domain}`;

  await sql`
    UPDATE app.email_senders
    SET verification_status = ${verificationStatus},
        verification_error = ${verificationError},
        verified_at_ms = ${hasSpf ? now : null},
        updated_at_ms = ${now}
    WHERE id = ${senderId} AND org_id = ${organizationId}
  `;

  const updated = await sql<EmailSenderRow[]>`
    SELECT ${sql.unsafe(SENDER_SELECT)}
    FROM app.email_senders s
    LEFT JOIN app.connector_credentials c
      ON c.id = s.credential_id AND c.org_id = s.org_id
    WHERE s.id = ${senderId} AND s.org_id = ${organizationId}
    LIMIT 1
  `;
  const result = updated[0];
  if (!result) {
    throw new ConversationError(
      'email_sender_not_found',
      'Email sender not found',
      404,
    );
  }
  return result;
}

export async function deleteEmailSender(
  sql: Sql,
  organizationId: string,
  senderId: string,
): Promise<void> {
  const deleted = await sql<{ id: string }[]>`
    DELETE FROM app.email_senders
    WHERE id = ${senderId} AND org_id = ${organizationId}
    RETURNING id
  `;
  if (deleted.length === 0) {
    throw new ConversationError(
      'email_sender_not_found',
      'Email sender not found',
      404,
    );
  }
}

export async function loadVerifiedSendersForCredential(
  sql: Sql,
  args: { organizationId: string; credentialId: string },
): Promise<VerifiedSenderAllowlist> {
  const rows = await sql<{ kind: EmailSenderKind; value: string }[]>`
    SELECT kind, value
    FROM app.email_senders
    WHERE org_id = ${args.organizationId}
      AND credential_id = ${args.credentialId}
      AND verification_status = 'verified'
  `;
  const domains: string[] = [];
  const addresses: string[] = [];
  for (const row of rows) {
    if (row.kind === 'domain') domains.push(row.value);
    else addresses.push(row.value);
  }
  return { domains, addresses };
}

interface ActiveCredentialRow {
  id: string;
  connectorSlug: string;
  name: string;
  isDefault: boolean;
  config: Record<string, string | number | boolean> | null;
}

interface VerifiedSenderRecord {
  id: string;
  credentialId: string;
  kind: EmailSenderKind;
  value: string;
  displayName: string | null;
  scope: EmailSenderScope;
  ownerUserId: string | null;
}

function canMemberUseAddressRow(
  row: VerifiedSenderRecord,
  userId: string,
  normalizedUserEmail: string | undefined,
): boolean {
  if (row.scope === 'org') return true;
  if (row.ownerUserId && row.ownerUserId === userId) return true;
  return normalizedUserEmail !== undefined && row.value === normalizedUserEmail;
}

/**
 * Resolve every outbound From option the logged-in user is authorized to pick
 * in the composer:
 *  1. Their own Tale account email, when it matches a verified address or domain.
 *  2. Verified org-wide shared addresses (e.g. `admin@activ.ng`).
 *  3. Active connected mailbox addresses (IMAP/SMTP, Gmail, Outlook).
 */
export async function resolveAvailableSendersForUser(
  sql: Sql,
  args: {
    organizationId: string;
    userId: string;
    userEmail?: string;
  },
): Promise<AvailableEmailSender[]> {
  const credentials = await sql<ActiveCredentialRow[]>`
    SELECT id, connector_slug AS "connectorSlug", name,
           is_default AS "isDefault", config
    FROM app.connector_credentials
    WHERE org_id = ${args.organizationId}
      AND status = 'active'
      AND connector_slug = ANY(${[...EMAIL_CONNECTOR_SLUGS]})
    ORDER BY is_default DESC, name ASC
  `;
  if (credentials.length === 0) return [];

  const credentialById = new Map(credentials.map((cred) => [cred.id, cred]));
  const verifiedRows = await sql<VerifiedSenderRecord[]>`
    SELECT id, credential_id AS "credentialId", kind, value,
           display_name AS "displayName", scope,
           owner_user_id AS "ownerUserId"
    FROM app.email_senders
    WHERE org_id = ${args.organizationId}
      AND verification_status = 'verified'
    ORDER BY kind ASC, value ASC
  `;

  const activeVerified = verifiedRows.filter((row) =>
    credentialById.has(row.credentialId),
  );
  const result: AvailableEmailSender[] = [];
  const seenAddresses = new Set<string>();

  const pushSender = (entry: AvailableEmailSender) => {
    const key = `${entry.credentialId}:${entry.address.toLowerCase()}`;
    if (seenAddresses.has(key)) return;
    seenAddresses.add(key);
    result.push(entry);
  };

  const normalizedUserEmail =
    args.userEmail && looksLikeEmailAddress(args.userEmail)
      ? normalizeValue(args.userEmail)
      : undefined;

  if (
    normalizedUserEmail !== undefined &&
    !isPublicEmailDomain(emailDomain(normalizedUserEmail))
  ) {
    const userDomain = emailDomain(normalizedUserEmail);
    const matchingAddress = activeVerified.find(
      (row) =>
        row.kind === 'address' &&
        row.value === normalizedUserEmail &&
        canMemberUseAddressRow(row, args.userId, normalizedUserEmail),
    );
    const matchingDomain = activeVerified.find(
      (row) => row.kind === 'domain' && row.value === userDomain,
    );
    const matched = matchingAddress ?? matchingDomain;
    if (matched) {
      const cred = credentialById.get(matched.credentialId);
      if (cred) {
        pushSender({
          address: normalizedUserEmail,
          ...(matched.displayName ? { displayName: matched.displayName } : {}),
          credentialId: cred.id,
          connectorSlug: cred.connectorSlug,
          kind: 'user',
          label: normalizedUserEmail,
        });
      }
    }
  }

  for (const row of activeVerified) {
    if (row.kind !== 'address' || row.scope !== 'self') continue;
    if (!canMemberUseAddressRow(row, args.userId, normalizedUserEmail)) {
      continue;
    }
    const cred = credentialById.get(row.credentialId);
    if (!cred) continue;
    pushSender({
      address: row.value,
      ...(row.displayName ? { displayName: row.displayName } : {}),
      credentialId: cred.id,
      connectorSlug: cred.connectorSlug,
      kind: 'user',
      label: row.displayName ? `${row.displayName} <${row.value}>` : row.value,
    });
  }

  for (const row of activeVerified) {
    if (row.kind !== 'address' || row.scope !== 'org') continue;
    const cred = credentialById.get(row.credentialId);
    if (!cred) continue;
    pushSender({
      address: row.value,
      ...(row.displayName ? { displayName: row.displayName } : {}),
      credentialId: cred.id,
      connectorSlug: cred.connectorSlug,
      kind: 'shared',
      label: row.displayName ? `${row.displayName} <${row.value}>` : row.value,
    });
  }

  for (const cred of credentials) {
    const mailboxFrom = storedImapFromAddress({
      config: cred.config ?? undefined,
    });
    if (!mailboxFrom) continue;
    const normalized = normalizeValue(mailboxFrom);
    pushSender({
      address: normalized,
      credentialId: cred.id,
      connectorSlug: cred.connectorSlug,
      kind: 'mailbox',
      label: cred.name ? `${cred.name} <${normalized}>` : normalized,
    });
  }

  return result;
}

/**
 * Authoritative server-side sender guard on outbound compose/reply.
 * Confirms the user may send from `from` through the chosen credential,
 * preventing teammates from spoofing another teammate's address even when
 * they share a verified domain.
 */
export async function assertSenderAllowed(
  sql: Sql,
  args: {
    organizationId: string;
    userId: string;
    userEmail?: string;
    credentialId?: string;
    connectorName: string;
    from: string;
  },
): Promise<void> {
  const requested = normalizeValue(args.from);
  if (!looksLikeEmailAddress(requested)) {
    throw new ConversationError(
      'invalid_sender_address',
      'Invalid sender email address',
      400,
    );
  }

  const credentials = await sql<ActiveCredentialRow[]>`
    SELECT id, connector_slug AS "connectorSlug", name,
           is_default AS "isDefault", config
    FROM app.connector_credentials
    WHERE org_id = ${args.organizationId}
      AND status = 'active'
      AND connector_slug = ${args.connectorName}
    ORDER BY is_default DESC
  `;
  const targetCred =
    args.credentialId !== undefined
      ? credentials.find((c) => c.id === args.credentialId)
      : credentials[0];
  if (!targetCred) {
    throw new ConversationError(
      'credential_not_found',
      'No active mailbox credential is available for this sender',
      400,
    );
  }

  const mailboxFrom = storedImapFromAddress({
    config: targetCred.config ?? undefined,
  });
  const normalizedUserEmail =
    args.userEmail && looksLikeEmailAddress(args.userEmail)
      ? normalizeValue(args.userEmail)
      : undefined;

  // Check verified sender entries linked to this credential first.
  const verifiedRows = await sql<VerifiedSenderRecord[]>`
    SELECT id, credential_id AS "credentialId", kind, value,
           display_name AS "displayName", scope,
           owner_user_id AS "ownerUserId"
    FROM app.email_senders
    WHERE org_id = ${args.organizationId}
      AND credential_id = ${targetCred.id}
      AND verification_status = 'verified'
  `;

  const exactAddressMatch = verifiedRows.find(
    (row) => row.kind === 'address' && row.value === requested,
  );
  if (exactAddressMatch) {
    if (
      canMemberUseAddressRow(
        exactAddressMatch,
        args.userId,
        normalizedUserEmail,
      )
    ) {
      return;
    }
    throw new ConversationError(
      'sender_not_allowed',
      'You are not authorized to send from this email address',
      403,
    );
  }

  const requestedDomain = emailDomain(requested);
  const domainMatch = verifiedRows.find(
    (row) => row.kind === 'domain' && row.value === requestedDomain,
  );
  if (domainMatch && !isPublicEmailDomain(requestedDomain)) {
    // A verified org domain authorizes each member to send as THEIR OWN
    // account email on that domain (or the mailbox's own address), never as
    // another teammate's address.
    if (
      (normalizedUserEmail !== undefined &&
        requested === normalizedUserEmail) ||
      (mailboxFrom !== undefined && requested === normalizeValue(mailboxFrom))
    ) {
      return;
    }
    throw new ConversationError(
      'sender_not_allowed',
      'You can only send as your own verified email address on this domain',
      403,
    );
  }

  // Legacy fallback: allow the mailbox's own configured From or a same-domain
  // alias on its non-public domain when not overridden by a verified domain.
  if (mailboxFrom !== undefined) {
    const normalizedMailbox = normalizeValue(mailboxFrom);
    if (
      requested === normalizedMailbox ||
      sameMailboxAliasDomain(requested, normalizedMailbox)
    ) {
      return;
    }
  }

  throw new ConversationError(
    'sender_not_allowed',
    'This sender address is not verified for your organization',
    403,
  );
}
