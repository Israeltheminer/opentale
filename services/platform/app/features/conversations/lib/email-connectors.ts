/**
 * Sender/inbox helpers for the compose dialog.
 *
 * Compose sends through the org's connected inbox providers — the SAME set the
 * Inbox's channel filter derives (installed inbox automations' required
 * connectors, resolved to active credentials via `useRequiredConnectors`).
 * These pure helpers shape a resolved connector into a sender option and
 * validate a dynamic sender address, kept React-free so they're unit-testable
 * without rendering.
 *
 * The consumer-domain list is NOT restated here: `isPublicEmailDomain` is the
 * send path's own guard, imported so the UI can never accept a sender the server
 * would refuse.
 */

import { isPublicEmailDomain } from '@/lib/shared/conversations/reply-from';

/** A connected, email-capable mailbox the compose dialog can send through. */
export interface EmailConnectorOption {
  /** The mailbox's connector credential — passed as `credentialId`. One
   *  connector can hold several mailboxes, so this, not `slug`, is the key. */
  credentialId: string;
  /** Connector slug — passed to the backend as `connectorName`. */
  slug: string;
  /** Human title for the picker: the mailbox's name (e.g. "Support"). */
  title: string;
  /** Connector kind (`imap_smtp` | `rest_api` | …) — drives sender editability. */
  type: string;
  /** Configured send address, when the connector exposes one (imap_smtp). */
  fromAddress?: string;
  /** Explicit member-scoped sending domain configured on the credential. */
  sendingDomain?: string;
}

const DOMAIN_PATTERN =
  /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

function configuredSendingDomain(
  connectionConfig: unknown,
): string | undefined {
  if (!isRecord(connectionConfig)) return undefined;
  const raw = connectionConfig.sendingDomain;
  if (typeof raw !== 'string') return undefined;
  const domain = raw.trim().toLowerCase();
  if (!DOMAIN_PATTERN.test(domain) || isPublicEmailDomain(domain)) {
    return undefined;
  }
  return domain;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A connector config's send address (`fromAddress`), when it has one. */
export function configuredFromAddress(
  connectionConfig: unknown,
): string | undefined {
  return isRecord(connectionConfig) &&
    typeof connectionConfig.fromAddress === 'string' &&
    connectionConfig.fromAddress.trim().length > 0
    ? connectionConfig.fromAddress.trim()
    : undefined;
}

/**
 * Shape a resolved inbox connector (the merged file-config + credential object
 * from `useRequiredConnectors`) into a sender option. `slug` is passed
 * explicitly — it is the stable key the backend expects as `connectorName`.
 */
export function resolvedEmailOption(
  slug: string,
  connector: unknown,
): Omit<EmailConnectorOption, 'credentialId'> {
  const rec = isRecord(connector) ? connector : {};
  const fromAddress = configuredFromAddress(rec.connectionConfig);
  const sendingDomain = configuredSendingDomain(rec.connectionConfig);
  return {
    slug,
    title:
      typeof rec.title === 'string' && rec.title.trim().length > 0
        ? rec.title
        : slug,
    type: typeof rec.type === 'string' ? rec.type : '',
    fromAddress,
    ...(sendingDomain !== undefined ? { sendingDomain } : {}),
  };
}

/**
 * Whether the sender address is user-choosable for this connector. True only
 * for legacy `imap_smtp` credentials without an explicit `sendingDomain` (which
 * restricts sending to the member's own email or the mailbox's `fromAddress`)
 * over a non-public configured `fromAddress` domain.
 */
export function supportsDynamicSender(
  connector: Omit<EmailConnectorOption, 'credentialId'> | null | undefined,
): boolean {
  if (connector?.type !== 'imap_smtp') return false;
  if (connector.sendingDomain) return false;
  if (typeof connector.fromAddress !== 'string') return false;
  const domain = emailDomain(connector.fromAddress);
  return domain !== '' && !isPublicEmailDomain(domain);
}

/** Lowercased domain part of an email address, or '' when it has none. */
export function emailDomain(address: string): string {
  const at = address.lastIndexOf('@');
  return at === -1 ? '' : address.slice(at + 1).toLowerCase();
}

/**
 * A candidate sender is valid when it is `localpart@domain` on the given
 * verified `domain`, with a non-empty local part and no whitespace. Mirrors the
 * server-side guard (`resolveReplyFrom` → `sameMailboxAliasDomain`), so the UI
 * blocks a mismatch the backend would otherwise silently drop back to the
 * configured From — including a same-domain alias on a consumer host, which is
 * another person's mailbox rather than an alias of ours.
 */
export function isSenderAddressValid(
  candidate: string,
  domain: string,
): boolean {
  const trimmed = candidate.trim();
  if (trimmed === '' || /\s/.test(trimmed)) return false;
  const at = trimmed.lastIndexOf('@');
  if (at <= 0) return false;
  const candidateDomain = emailDomain(trimmed);
  if (isPublicEmailDomain(candidateDomain)) return false;
  return candidateDomain === domain.toLowerCase();
}
