import { describe, expect, it } from 'vitest';

import {
  extractRecipientAddresses,
  isValidRecipientEmail,
  MAX_RECIPIENTS_PER_FIELD,
  normalizeRecipientList,
  splitToAsBcc,
  visibleWireRecipients,
} from './recipients';

describe('isValidRecipientEmail', () => {
  it('accepts valid email addresses and trims surrounding whitespace', () => {
    expect(isValidRecipientEmail('alice@example.com')).toBe(true);
    expect(isValidRecipientEmail('  Alice.Smith+tag@sub.example.com  ')).toBe(
      true,
    );
  });

  it('rejects empty strings, malformed addresses, and oversized inputs', () => {
    expect(isValidRecipientEmail('')).toBe(false);
    expect(isValidRecipientEmail('   ')).toBe(false);
    expect(isValidRecipientEmail('not-an-email')).toBe(false);
    expect(isValidRecipientEmail('alice@')).toBe(false);
    expect(isValidRecipientEmail(`${'a'.repeat(310)}@example.com`)).toBe(false);
  });

  it('rejects CR/LF characters and the unknown-contact placeholder', () => {
    expect(isValidRecipientEmail('alice@example.com\nBcc: evil@x.test')).toBe(
      false,
    );
    expect(isValidRecipientEmail('alice@example.com\rCc: evil@x.test')).toBe(
      false,
    );
    expect(isValidRecipientEmail('unknown@example.com')).toBe(false);
    expect(isValidRecipientEmail('UNKNOWN@EXAMPLE.COM')).toBe(false);
  });
});

describe('normalizeRecipientList', () => {
  it('trims, drops blanks, and deduplicates case-insensitively while preserving order', () => {
    expect(
      normalizeRecipientList([
        '  Alice@Example.com ',
        '',
        'bob@example.com',
        'alice@example.com',
        '  ',
        'BOB@EXAMPLE.COM',
        'carol@example.com',
      ]),
    ).toEqual(['Alice@Example.com', 'bob@example.com', 'carol@example.com']);
  });

  it('returns an empty array for undefined or empty inputs', () => {
    expect(normalizeRecipientList()).toEqual([]);
    expect(normalizeRecipientList([])).toEqual([]);
  });

  it('exposes the per-field recipient cap', () => {
    expect(MAX_RECIPIENTS_PER_FIELD).toBe(50);
  });
});

describe('splitToAsBcc', () => {
  it('keeps the first To and moves further To addresses into Bcc', () => {
    expect(
      splitToAsBcc({
        to: ['a@ex.com', 'b@ex.com', 'c@ex.com'],
        cc: ['cc@ex.com'],
      }),
    ).toEqual({
      to: ['a@ex.com'],
      cc: ['cc@ex.com'],
      bcc: ['b@ex.com', 'c@ex.com'],
    });
  });

  it('merges an existing Bcc and deduplicates against moved To', () => {
    expect(
      splitToAsBcc({
        to: ['A@ex.com', 'b@ex.com'],
        bcc: ['B@ex.com', 'd@ex.com'],
      }),
    ).toEqual({
      to: ['A@ex.com'],
      cc: [],
      bcc: ['b@ex.com', 'd@ex.com'],
    });
  });

  it('is a no-op when To already has a single address', () => {
    expect(
      splitToAsBcc({
        to: ['a@ex.com'],
        bcc: ['hidden@ex.com'],
      }),
    ).toEqual({
      to: ['a@ex.com'],
      cc: [],
      bcc: ['hidden@ex.com'],
    });
  });
});

describe('visibleWireRecipients', () => {
  it('lists only the first To plus Cc (extra To become Bcc)', () => {
    expect(
      visibleWireRecipients(
        ['a@ex.com', 'b@ex.com'],
        ['cc@ex.com', 'a@ex.com'],
      ),
    ).toEqual(['a@ex.com', 'cc@ex.com']);
  });
});

describe('extractRecipientAddresses', () => {
  it('extracts and normalizes outbound string arrays', () => {
    expect(
      extractRecipientAddresses([
        ' alice@example.com ',
        'ALICE@example.com',
        'bob@example.com',
      ]),
    ).toEqual(['alice@example.com', 'bob@example.com']);
  });

  it('extracts and normalizes inbound envelope object arrays', () => {
    expect(
      extractRecipientAddresses([
        { name: 'Alice', address: 'alice@example.com' },
        { address: 'bob@example.com' },
        { name: 'Dup Alice', address: 'ALICE@example.com' },
      ]),
    ).toEqual(['alice@example.com', 'bob@example.com']);
  });

  it('returns undefined when empty or non-array', () => {
    expect(extractRecipientAddresses(undefined)).toBeUndefined();
    expect(extractRecipientAddresses([])).toBeUndefined();
    expect(extractRecipientAddresses(['   '])).toBeUndefined();
    expect(extractRecipientAddresses('alice@example.com')).toBeUndefined();
  });
});
