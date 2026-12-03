import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';

import { cleanup, render, screen, waitFor } from '@/tests/utils/render';

import '@/app/globals.css';

import { ContactRecipientPicker } from './contact-recipient-picker';

interface MockContact {
  _id: string;
  _creationTime: number;
  organizationId: string;
  source: 'manual_import';
  name?: string;
  email?: string;
}

const state = vi.hoisted(() => ({
  rows: [] as MockContact[],
  selected: null as MockContact | null,
}));

vi.mock('@/app/features/contacts/hooks/queries', () => ({
  useContacts: (_orgId: string, search?: string) => {
    const q = search?.trim().toLowerCase() ?? '';
    const contacts =
      q === ''
        ? state.rows
        : state.rows.filter(
            (c) =>
              c.email?.toLowerCase().includes(q) ||
              c.name?.toLowerCase().includes(q),
          );
    return { contacts, isLoading: false };
  },
  useContact: (id?: string) => (id ? state.selected : null),
}));

vi.mock('@/app/hooks/use-ability', () => ({
  useAbility: () => ({
    can: () => true,
    cannot: () => false,
  }),
}));

vi.mock('@tale/ui/use-debounce', () => ({
  useDebounce: (value: string) => value,
}));

function makeContact(
  id: string,
  name: string,
  email: string,
  offset = 0,
): MockContact {
  return {
    _id: id,
    _creationTime: Date.now() + offset,
    organizationId: 'org-1',
    source: 'manual_import',
    name,
    email,
  };
}

function Harness({ initialPrimary }: { initialPrimary?: string | null }) {
  const [client] = useState(() => new QueryClient());
  const [emails, setEmails] = useState<string[]>([]);
  const [primaryId, setPrimaryId] = useState<string>(initialPrimary ?? '');
  return (
    <QueryClientProvider client={client}>
      <div className="max-w-md p-6">
        <ContactRecipientPicker
          organizationId="org-1"
          emails={emails}
          onEmailsChange={setEmails}
          primaryContactId={primaryId || null}
          onPrimaryContactIdChange={setPrimaryId}
        />
      </div>
    </QueryClientProvider>
  );
}

beforeEach(async () => {
  await page.viewport(1024, 768);
  state.selected = null;
  state.rows = [
    makeContact('c-1', 'Alice Primary', 'dup@example.com', 1),
    makeContact('c-2', 'Alice Duplicate', 'DUP@example.com', 2),
    makeContact('c-3', 'Bob Helper', 'bob@example.com', 3),
  ];
});

afterEach(cleanup);

describe('ContactRecipientPicker (real browser)', () => {
  it('opens the popover, selects duplicate-email and direct recipients, and removes chips without React update loops', async () => {
    const errors: Error[] = [];
    const onError = (e: ErrorEvent) => {
      errors.push(e.error instanceof Error ? e.error : new Error(e.message));
    };
    window.addEventListener('error', onError);

    try {
      render(<Harness />);

      const trigger = screen.getByRole('combobox', { name: /^To/ });
      await userEvent.click(trigger);

      await waitFor(() => {
        expect(screen.getByRole('listbox')).toBeVisible();
      });

      await userEvent.click(
        screen.getByRole('option', { name: /Alice Primary/ }),
      );
      await userEvent.click(screen.getByRole('option', { name: /Bob Helper/ }));

      const inputs = screen.getAllByRole('combobox');
      const searchInput = inputs[inputs.length - 1];
      if (!searchInput) throw new Error('Expected search input');
      await userEvent.type(searchInput, 'carol@example.com');

      await userEvent.click(
        screen.getByRole('option', { name: /Use "carol@example\.com"/i }),
      );

      await userEvent.click(
        screen.getByRole('button', { name: /Remove Bob Helper/i }),
      );

      await userEvent.keyboard('{Escape}');

      await waitFor(() => {
        expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
      });
      expect(
        screen.getByRole('button', { name: /Remove Alice Primary/i }),
      ).toBeVisible();
      expect(
        screen.getByRole('button', { name: /Remove carol@example\.com/i }),
      ).toBeVisible();
      expect(errors).toEqual([]);
    } finally {
      window.removeEventListener('error', onError);
    }
  });
});
