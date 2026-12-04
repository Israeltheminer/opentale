import { describe, expect, it } from 'vitest';

import {
  CSAT_SNIPPET,
  filterStaffCommands,
  insertStaffSnippet,
  matchStaffCommandQuery,
  STAFF_COMMANDS,
} from './staff-commands';

describe('staff-commands', () => {
  it('matches trailing slash queries for /csat', () => {
    expect(matchStaffCommandQuery('/')).toBe('/');
    expect(matchStaffCommandQuery('/cs')).toBe('/cs');
    expect(matchStaffCommandQuery('/CSAT')).toBe('/csat');
    expect(matchStaffCommandQuery('Thanks for reaching out!\n/csat')).toBe(
      '/csat',
    );
    expect(matchStaffCommandQuery('See https://example.com/csat')).toBeNull();
    expect(matchStaffCommandQuery('/unknown')).toBeNull();
    expect(matchStaffCommandQuery('Regular reply')).toBeNull();
  });

  it('filters commands matching query', () => {
    expect(filterStaffCommands(null)).toEqual([]);
    expect(filterStaffCommands('/')).toEqual(STAFF_COMMANDS);
    expect(filterStaffCommands('/cs')).toEqual(STAFF_COMMANDS);
    expect(filterStaffCommands('/xyz')).toEqual([]);
  });

  it('inserts snippet cleanly and removes trailing slash token', () => {
    expect(insertStaffSnippet('/csat', CSAT_SNIPPET)).toBe(CSAT_SNIPPET);
    expect(insertStaffSnippet('Glad we fixed it! /cs', CSAT_SNIPPET)).toBe(
      `Glad we fixed it!\n\n${CSAT_SNIPPET}`,
    );
    expect(insertStaffSnippet('Glad we fixed it!', CSAT_SNIPPET)).toBe(
      `Glad we fixed it!\n\n${CSAT_SNIPPET}`,
    );
  });
});
