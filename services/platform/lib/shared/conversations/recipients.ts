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
