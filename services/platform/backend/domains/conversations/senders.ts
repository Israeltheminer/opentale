import type { Sql } from 'postgres';

import {
  emailDomain,
  isPublicEmailDomain,
  sameMailboxAliasDomain,
  type VerifiedSenderAllowlist,
} from '../../../lib/shared/conversations/reply-from.ts';
import { looksLikeEmailAddress } from '../../../lib/shared/utils/email-address.ts';
import { storedImapFromAddress } from '../../core/connector_credentials/imap_from_address.ts';
import { ConversationError } from './service.ts';

export interface AvailableEmailSender {
  address: string;
  displayName?: string;
  credentialId: string;
  connectorSlug: string;
  kind: 'user' | 'mailbox';
  label: string;
  sendingDomain?: string;
}

const DOMAIN_PATTERN =
  /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

const EMAIL_CONNECTOR_SLUGS = ['imap-smtp', 'gmail', 'outlook'] as const;

interface ActiveCredentialRow {
  id: string;
  connectorSlug: string;
  name: string;
  isDefault: boolean;
  config: Record<string, string | number | boolean> | null;
}

function normalizeValue(value: string): string {
  return value.trim().toLowerCase();
}

function explicitSendingDomain(
  config: Record<string, string | number | boolean> | null | undefined,
): string | undefined {
  const raw = config?.sendingDomain;
  if (typeof raw !== 'string') return undefined;
  const domain = normalizeValue(raw);
  if (!DOMAIN_PATTERN.test(domain) || isPublicEmailDomain(domain)) {
    return undefined;
  }
  return domain;
}

/**
 * Custom domain authorized for member personal sending on an `imap-smtp`
 * credential: explicit `config.sendingDomain` first, else the non-public
 * domain of `config.fromAddress`.
 */
export function configuredSendingDomain(
  config: Record<string, string | number | boolean> | null | undefined,
): string | undefined {
  const explicit = explicitSendingDomain(config);
  if (explicit !== undefined) return explicit;
  const mailboxFrom = storedImapFromAddress({ config: config ?? undefined });
  if (mailboxFrom === undefined) return undefined;
  const domain = emailDomain(normalizeValue(mailboxFrom));
  return domain && !isPublicEmailDomain(domain) ? domain : undefined;
}

/**
 * Native `imap-smtp.send` allowlist for one credential, read directly from its
 * `connector_credentials` config (`sendingDomain`).
 */
export async function loadVerifiedSendersForCredential(
  sql: Sql,
  args: { organizationId: string; credentialId: string },
): Promise<VerifiedSenderAllowlist> {
  const rows = await sql<
    { config: Record<string, string | number | boolean> | null }[]
  >`
    SELECT config
    FROM app.connector_credentials
    WHERE id = ${args.credentialId}
      AND org_id = ${args.organizationId}
      AND status = 'active'
    LIMIT 1
  `;
  const domain = configuredSendingDomain(rows[0]?.config);
  return {
    domains: domain ? [domain] : [],
    addresses: [],
  };
}

/**
 * Resolve the outbound From / Inbox choices available to the logged-in user:
 *  1. Their own Tale account email (`kind: 'user'`), when an active `imap-smtp`
 *     credential has a matching non-public `sendingDomain`.
 *  2. Connected shared mailbox credentials (`kind: 'mailbox'`).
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

  const result: AvailableEmailSender[] = [];
  const seenKeys = new Set<string>();

  const pushSender = (entry: AvailableEmailSender) => {
    const key = `${entry.kind}:${entry.credentialId}:${entry.address.toLowerCase()}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    result.push(entry);
  };

  const normalizedUserEmail =
    args.userEmail && looksLikeEmailAddress(args.userEmail)
      ? normalizeValue(args.userEmail)
      : undefined;

  if (normalizedUserEmail !== undefined) {
    const userDomain = emailDomain(normalizedUserEmail);
    if (!isPublicEmailDomain(userDomain)) {
      const smtpCredentials = credentials.filter(
        (cred) => cred.connectorSlug === 'imap-smtp',
      );
      const personalCred =
        smtpCredentials.find(
          (cred) => explicitSendingDomain(cred.config) === userDomain,
        ) ??
        smtpCredentials.find(
          (cred) => configuredSendingDomain(cred.config) === userDomain,
        );
      if (personalCred) {
        pushSender({
          address: normalizedUserEmail,
          credentialId: personalCred.id,
          connectorSlug: personalCred.connectorSlug,
          kind: 'user',
          label: normalizedUserEmail,
        });
      }
    }
  }

  for (const cred of credentials) {
    const mailboxFrom = storedImapFromAddress({
      config: cred.config ?? undefined,
    });
    if (!mailboxFrom) continue;
    const normalized = normalizeValue(mailboxFrom);
    const explicitDomain = explicitSendingDomain(cred.config);
    pushSender({
      address: normalized,
      credentialId: cred.id,
      connectorSlug: cred.connectorSlug,
      kind: 'mailbox',
      label: cred.name ? `${cred.name} <${normalized}>` : normalized,
      ...(explicitDomain !== undefined
        ? { sendingDomain: explicitDomain }
        : {}),
    });
  }

  return result;
}

/**
 * Authoritative server-side sender guard on outbound compose.
 * A member may send as their own `user.email` on an active `imap-smtp`
 * credential's `sendingDomain`, or as the mailbox's own configured From —
 * never as another teammate's personal address.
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

  const normalizedUserEmail =
    args.userEmail && looksLikeEmailAddress(args.userEmail)
      ? normalizeValue(args.userEmail)
      : undefined;
  const mailboxFrom = storedImapFromAddress({
    config: targetCred.config ?? undefined,
  });

  const explicitDomain = explicitSendingDomain(targetCred.config);
  const requestedDomain = emailDomain(requested);

  if (
    explicitDomain !== undefined &&
    requestedDomain === explicitDomain &&
    !isPublicEmailDomain(requestedDomain) &&
    targetCred.connectorSlug === 'imap-smtp'
  ) {
    if (
      (normalizedUserEmail !== undefined &&
        requested === normalizedUserEmail) ||
      (mailboxFrom !== undefined && requested === normalizeValue(mailboxFrom))
    ) {
      return;
    }
    throw new ConversationError(
      'sender_not_allowed',
      'You can only send as your own email address on this domain',
      403,
    );
  }

  if (mailboxFrom !== undefined) {
    const normalizedMailbox = normalizeValue(mailboxFrom);
    if (
      requested === normalizedMailbox ||
      (explicitDomain === undefined &&
        sameMailboxAliasDomain(requested, normalizedMailbox))
    ) {
      return;
    }
  }

  throw new ConversationError(
    'sender_not_allowed',
    'This sender address is not configured for your mailbox',
    403,
  );
}
