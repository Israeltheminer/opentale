// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { checkAccessibility } from '@/tests/utils/a11y';
import { render, screen } from '@/tests/utils/render';

import { ContactRecipientPicker } from './contact-recipient-picker';

interface Row {
  _id: string;
  name?: string;
  email?: string;
}

/** What the mocked reads answer, per test. */
const state: {
  rows: Row[];
  searched: Row[] | null;
  selected: Row | null;
  isLoading: boolean;
  canWrite: boolean;
  duplicateHit: Row[];
} = {
  rows: [],
  searched: null,
  selected: null,
  isLoading: false,
  canWrite: true,
  duplicateHit: [],
};

const useContacts = vi.fn((_orgId: string, search?: string) => ({
  contacts: search && state.searched ? state.searched : state.rows,
  isLoading: state.isLoading,
}));

vi.mock('@/app/features/contacts/hooks/queries', () => ({
  useContacts: (orgId: string, search?: string) => useContacts(orgId, search),
  useContact: (id?: string) => (id ? state.selected : null),
}));

vi.mock('@/app/hooks/use-ability', () => ({
  useAbility: () => ({
    can: () => state.canWrite,
    cannot: () => !state.canWrite,
  }),
}));

// The debounce itself is covered in `@tale/ui`; collapsing it here keeps these
// assertions about the picker rather than about timers.
vi.mock('@tale/ui/use-debounce', () => ({
  useDebounce: (value: string) => value,
}));

const toast = vi.fn();
vi.mock('@tale/ui/use-toast', () => ({
  toast: (args: unknown) => toast(args),
}));

const ensureAdaptedQueryData = vi.fn(async () => state.duplicateHit);
vi.mock('@/app/lib/backend/prefetch', () => ({
  ensureAdaptedQueryData: () => ensureAdaptedQueryData(),
}));

vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useQueryClient: () => ({ invalidateQueries: vi.fn(async () => undefined) }),
}));

/** Stands in for the real form: exposes the seeded address and the two
 *  callbacks the picker wires, so a test can drive them directly. */
vi.mock('@/app/features/contacts/components/contact-create-dialog', () => ({
  ContactCreateDialog: ({
    initialEmail,
    onCreated,
    onDuplicateEmail,
  }: {
    initialEmail?: string;
    onCreated?: (id: string) => void;
    onDuplicateEmail?: (email: string) => Promise<string | null>;
  }) => (
    <div>
      <span data-testid="seeded-email">{initialEmail}</span>
      <button type="button" onClick={() => onCreated?.('contact-new')}>
        Stub save
      </button>
      <button
        type="button"
        onClick={() => {
          void onDuplicateEmail?.(initialEmail ?? '').then((id) => {
            if (id !== null && id !== undefined) onCreated?.(id);
          });
        }}
      >
        Stub duplicate
      </button>
    </div>
  ),
}));

function renderPicker(
  overrides: {
    emails?: string[];
    primaryContactId?: string | null;
    label?: string;
    onPrimaryContactIdChange?: (id: string) => void;
  } = {},
) {
  const onEmailsChange = vi.fn();
  const onPrimaryContactIdChange =
    overrides.onPrimaryContactIdChange ?? vi.fn();
  const result = render(
    <ContactRecipientPicker
      organizationId="org-1"
      label={overrides.label}
      emails={overrides.emails ?? []}
      onEmailsChange={onEmailsChange}
      primaryContactId={overrides.primaryContactId}
      onPrimaryContactIdChange={onPrimaryContactIdChange}
    />,
  );
  return { ...result, onEmailsChange, onPrimaryContactIdChange };
}

const ADD_ROW = /Add "jane@example.com" as a contact/i;
const USE_ROW = /Use "jane@example.com"/i;

async function openAndType(
  user: ReturnType<typeof render>['user'],
  text: string,
  triggerLabel = /^To/,
) {
  await user.click(screen.getByRole('combobox', { name: triggerLabel }));
  if (text !== '') {
    const inputs = screen.getAllByRole('combobox');
    const searchInput = inputs[inputs.length - 1];
    if (searchInput) await user.type(searchInput, text);
  }
}

beforeEach(() => {
  state.rows = [
    { _id: 'contact-1', name: 'Ada Lovelace', email: 'ada@example.com' },
    { _id: 'contact-2', name: 'Bob Builder', email: 'bob@example.com' },
  ];
  state.searched = null;
  state.selected = null;
  state.isLoading = false;
  state.canWrite = true;
  state.duplicateHit = [];
  useContacts.mockClear();
  toast.mockClear();
  ensureAdaptedQueryData.mockClear();
});

describe('ContactRecipientPicker', () => {
  it('narrows the contact list server-side with what was typed', async () => {
    const { user } = renderPicker();
    await openAndType(user, 'jane');
    expect(useContacts).toHaveBeenCalledWith('org-1', 'jane');
  });

  it('supports selecting multiple contacts and removing a chip', async () => {
    const { user, onEmailsChange, onPrimaryContactIdChange } = renderPicker({
      emails: ['ada@example.com'],
      primaryContactId: 'contact-1',
    });

    await openAndType(user, '');
    await user.click(screen.getByRole('option', { name: /Bob Builder/i }));

    expect(onEmailsChange).toHaveBeenCalledWith([
      'ada@example.com',
      'bob@example.com',
    ]);
    expect(onPrimaryContactIdChange).not.toHaveBeenCalledWith('');

    await user.keyboard('{Escape}');
    await user.click(
      screen.getByRole('button', { name: 'Remove Ada Lovelace' }),
    );
    expect(onEmailsChange).toHaveBeenLastCalledWith([]);
  });

  it('offers both Use email and Add as contact when an address matches no contact', async () => {
    state.searched = [];
    const { user } = renderPicker();
    await openAndType(user, 'jane@example.com');
    expect(screen.getByRole('option', { name: USE_ROW })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: ADD_ROW })).toBeInTheDocument();
  });

  it('adds a direct email address without creating a contact, even when canWrite is false', async () => {
    state.searched = [];
    state.canWrite = false;
    const { user, onEmailsChange } = renderPicker();
    await openAndType(user, 'jane@example.com');
    expect(screen.queryByRole('option', { name: ADD_ROW })).toBeNull();
    await user.click(screen.getByRole('option', { name: USE_ROW }));
    expect(onEmailsChange).toHaveBeenCalledWith(['jane@example.com']);
  });

  it('withholds offers for text that is not an address', async () => {
    state.searched = [];
    const { user } = renderPicker();
    await openAndType(user, 'jane');
    expect(screen.queryByRole('option', { name: /as a contact/i })).toBeNull();
    expect(screen.queryByRole('option', { name: /^Use /i })).toBeNull();
    expect(
      screen.getByText(/Type a full email address to add a new contact/i),
    ).toBeInTheDocument();
  });

  it('withholds offers for an address a contact already carries, whatever the casing', async () => {
    state.searched = [
      { _id: 'contact-9', name: 'Jane Doe', email: 'Jane@Example.com' },
    ];
    const { user } = renderPicker();
    await openAndType(user, 'jane@example.com');
    expect(screen.queryByRole('option', { name: /as a contact/i })).toBeNull();
    expect(screen.queryByRole('option', { name: USE_ROW })).toBeNull();
  });

  it('withholds offers for the unknown-address placeholder', async () => {
    state.searched = [];
    const { user } = renderPicker();
    await openAndType(user, 'unknown@example.com');
    expect(screen.queryByRole('option', { name: /as a contact/i })).toBeNull();
    expect(
      screen.queryByRole('option', { name: /Use "unknown@example.com"/i }),
    ).toBeNull();
  });

  it('withholds offers while the search is still in flight', async () => {
    state.searched = [];
    state.isLoading = true;
    const { user } = renderPicker();
    await openAndType(user, 'jane@example.com');
    expect(screen.queryByRole('option', { name: ADD_ROW })).toBeNull();
    expect(screen.queryByRole('option', { name: USE_ROW })).toBeNull();
  });

  it('seeds the create form with the typed address and takes the new contact and email', async () => {
    state.searched = [];
    const { user, onEmailsChange, onPrimaryContactIdChange } = renderPicker();
    await openAndType(user, 'jane@example.com');
    await user.click(screen.getByRole('option', { name: ADD_ROW }));
    expect(screen.getByTestId('seeded-email')).toHaveTextContent(
      'jane@example.com',
    );
    await user.click(screen.getByRole('button', { name: 'Stub save' }));
    expect(onPrimaryContactIdChange).toHaveBeenCalledWith('contact-new');
    expect(onEmailsChange).toHaveBeenCalledWith(['jane@example.com']);
  });

  it('keeps naming the selected contact chip when the search excludes it', async () => {
    state.selected = {
      _id: 'contact-42',
      name: 'Grace Hopper',
      email: 'grace@example.com',
    };
    state.searched = [
      { _id: 'contact-7', name: 'Jane Doe', email: 'jane@example.com' },
    ];
    const { user } = renderPicker({
      emails: ['grace@example.com'],
      primaryContactId: 'contact-42',
    });
    await openAndType(user, 'jane');
    expect(screen.getByRole('combobox', { name: /^To/ })).toHaveTextContent(
      'Grace Hopper',
    );
  });

  it('recovers from a duplicate by selecting the contact that already exists', async () => {
    state.searched = [];
    state.duplicateHit = [
      { _id: 'contact-existing', email: 'jane@example.com' },
    ];
    const { user, onEmailsChange, onPrimaryContactIdChange } = renderPicker();
    await openAndType(user, 'jane@example.com');
    await user.click(screen.getByRole('option', { name: ADD_ROW }));
    await user.click(screen.getByRole('button', { name: 'Stub duplicate' }));
    expect(onPrimaryContactIdChange).toHaveBeenCalledWith('contact-existing');
    expect(onEmailsChange).toHaveBeenCalledWith(['jane@example.com']);
    expect(toast).toHaveBeenCalled();
  });

  it('leaves a duplicate it cannot resolve to the dialog', async () => {
    state.searched = [];
    state.duplicateHit = [];
    const { user, onEmailsChange, onPrimaryContactIdChange } = renderPicker();
    await openAndType(user, 'jane@example.com');
    await user.click(screen.getByRole('option', { name: ADD_ROW }));
    await user.click(screen.getByRole('button', { name: 'Stub duplicate' }));
    expect(onPrimaryContactIdChange).not.toHaveBeenCalled();
    expect(onEmailsChange).not.toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalled();
  });

  it('supports custom labels for CC and BCC pickers', () => {
    renderPicker({ label: 'CC', emails: ['ada@example.com'] });
    expect(screen.getByRole('combobox', { name: 'CC' })).toHaveTextContent(
      'Ada Lovelace',
    );
  });

  it('has no accessibility violations with the offers on screen', async () => {
    state.searched = [];
    const { user, container } = renderPicker();
    await openAndType(user, 'jane@example.com');
    await checkAccessibility(container);
  });

  it('does not loop or duplicate options when multiple contacts share the same email', async () => {
    state.rows = [
      { _id: 'c-1', name: 'Alice First', email: 'shared@example.com' },
      { _id: 'c-2', name: 'Alice Second', email: 'SHARED@example.com' },
      { _id: 'c-3', name: 'Bob Other', email: 'bob@example.com' },
    ];
    state.selected = {
      _id: 'c-2',
      name: 'Alice Second',
      email: 'SHARED@example.com',
    };

    const { user, onEmailsChange } = renderPicker({
      emails: ['SHARED@example.com'],
      primaryContactId: 'c-2',
    });

    await openAndType(user, '');
    const options = screen.getAllByRole('option');
    expect(options).toHaveLength(2);
    expect(screen.getByRole('option', { name: /Alice First/ })).toBeVisible();
    expect(screen.getByRole('option', { name: /Bob Other/ })).toBeVisible();

    await user.click(screen.getByRole('option', { name: /Bob Other/ }));
    expect(onEmailsChange).toHaveBeenCalledWith([
      'SHARED@example.com',
      'bob@example.com',
    ]);
  });
});
