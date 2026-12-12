import { z } from 'zod';

import { UNKNOWN_CONTACT_EMAIL } from './reply-recipient';

export const MAX_RECIPIENTS_PER_FIELD = 50;

const EMAIL_SCHEMA = z.string().email();

/**
 * Validate a single outbound recipient email address: trimmed, bounded to
 * 320 characters, single-line (no CR/LF header injection), syntactically an
 * email address, and not the unknown-contact placeholder.
 */
export function isValidRecipientEmail(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed === '' || trimmed.length > 320) return false;
  if (/[\r\n]/.test(trimmed)) return false;
  if (trimmed.toLowerCase() === UNKNOWN_CONTACT_EMAIL) return false;
  return EMAIL_SCHEMA.safeParse(trimmed).success;
}

/**
 * Trim each address, drop empty strings, and deduplicate case-insensitively
 * while preserving first-seen order and casing.
 */
export function normalizeRecipientList(
  addresses?: readonly string[],
): string[] {
  if (!addresses || addresses.length === 0) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of addresses) {
    const trimmed = raw.trim();
    if (trimmed === '') continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
  }
  return result;
}

/**
 * Composer To may hold several addresses; the wire keeps only the first as
 * To and moves every further To into Bcc so recipients cannot see each other.
 * Cc is unchanged. Explicit `bcc` (automations, retry of already-split mail)
 * is merged into Bcc. Deduplicated case-insensitively; first-seen casing wins.
 */
export function splitToAsBcc(args: {
  to?: readonly string[];
  cc?: readonly string[];
  bcc?: readonly string[];
}): { to: string[]; cc: string[]; bcc: string[] } {
  const toList = normalizeRecipientList(args.to);
  const cc = normalizeRecipientList(args.cc);
  const existingBcc = normalizeRecipientList(args.bcc);
  if (toList.length === 0) {
    return { to: [], cc, bcc: existingBcc };
  }
  const [first, ...extras] = toList;
  // first is defined: toList.length > 0
  const to = [first as string];
  const bcc = normalizeRecipientList([...extras, ...existingBcc]);
  return { to, cc, bcc };
}

/**
 * Addresses that remain visible on the wire after {@link splitToAsBcc}: the
 * first To plus every Cc. Extra To addresses become Bcc and are not listed.
 */
export function visibleWireRecipients(
  to: ReadonlyArray<string>,
  cc: ReadonlyArray<string>,
): string[] {
  const { to: wireTo, cc: wireCc } = splitToAsBcc({ to, cc });
  return normalizeRecipientList([...wireTo, ...wireCc]);
}

/**
 * Extract normalized recipient addresses from either an outbound `string[]` or
 * a synced email envelope's `Array<{ name?: string; address?: string }>`.
 */
export function extractRecipientAddresses(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const addresses: string[] = [];
  for (const entry of raw) {
    if (typeof entry === 'string') {
      addresses.push(entry);
    } else if (
      typeof entry === 'object' &&
      entry !== null &&
      'address' in entry
    ) {
      const addr = entry.address;
      if (typeof addr === 'string') {
        addresses.push(addr);
      }
    }
  }
  const normalized = normalizeRecipientList(addresses);
  return normalized.length > 0 ? normalized : undefined;
}
