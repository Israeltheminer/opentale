'use client';

import { MultiSelect, type MultiSelectOption } from '@tale/ui/multi-select';
import { useDebounce } from '@tale/ui/use-debounce';
import { toast } from '@tale/ui/use-toast';
import { useQueryClient } from '@tanstack/react-query';
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

import { ContactCreateDialog } from '@/app/features/contacts/components/contact-create-dialog';
import {
  useContact,
  useContacts,
  type Contact,
} from '@/app/features/contacts/hooks/queries';
import { canEmailContact } from '@/app/features/contacts/lib/contact-data';
import { useAbility } from '@/app/hooks/use-ability';
import { ensureAdaptedQueryData } from '@/app/lib/backend/prefetch';
import { backendEntityPrefix } from '@/app/lib/backend/query-keys';
import { useT } from '@/lib/i18n/client';
import {
  isValidRecipientEmail,
  normalizeRecipientList,
} from '@/lib/shared/conversations/recipients';

/** Marks the "use raw email without creating a contact" action row. */
const USE_EMAIL_PREFIX = '__use_email__:';

/** Marks the "add what you typed as a contact" action row, carrying the
 *  address it would create. Reading the address off the value keeps the handler
 *  independent of when the picker resets its query. */
const CREATE_PREFIX = '__create_contact__:';

export interface ContactRecipientPickerProps {
  organizationId: string;
  label?: string;
  labelAction?: ReactNode;
  placeholder?: string;
  required?: boolean;
  /** Selected recipient email addresses. */
  emails: ReadonlyArray<string>;
  onEmailsChange: (emails: string[]) => void;
  /** Optional primary contact id (kept in sync when To picks contacts). */
  primaryContactId?: string | null;
  onPrimaryContactIdChange?: (contactId: string) => void;
  disabled?: boolean;
  error?: boolean;
}

interface CachedContactInfo {
  id: string;
  label: string;
  email: string;
}

function toOption(contact: {
  _id: string;
  name?: string;
  email?: string;
}): MultiSelectOption {
  const email = contact.email?.trim() ?? '';
  const name = contact.name?.trim();
  return {
    value: email,
    label: name || email || contact._id,
    ...(name && email ? { description: email } : {}),
  };
}

/**
 * Multi-recipient picker for Inbox compose and reply — backed by
 * {@link MultiSelect} with server-side contact search, direct email entry,
 * and inline contact creation.
 *
 * The typed query narrows the list SERVER-side so contacts beyond the first
 * page remain reachable; previously seen contacts are cached by lowercase email
 * so selected chips keep their display names even as search results change.
 * Any valid email address that matches no contact can be used directly (for
 * all editors) or created as a new contact (when the member may write
 * contacts).
 */
export function ContactRecipientPicker({
  organizationId,
  label,
  labelAction,
  placeholder,
  required,
  emails,
  onEmailsChange,
  primaryContactId,
  onPrimaryContactIdChange,
  disabled,
  error,
}: ContactRecipientPickerProps) {
  const { t } = useT('conversations');
  const ability = useAbility();
  const queryClient = useQueryClient();
  const triggerId = useId();
  const restoreFocusRef = useRef<HTMLElement | null>(null);

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [addEmail, setAddEmail] = useState<string | null>(null);
  const [contactCache, setContactCache] = useState<
    Record<string, CachedContactInfo>
  >({});
  const typed = query.trim();
  const debounced = useDebounce(typed, 300);

  const { contacts, isLoading } = useContacts(organizationId, debounced);
  const selected = useContact(primaryContactId || undefined);

  useEffect(() => {
    setContactCache((prev) => {
      const seen = new Set<string>();
      const updates: Record<string, CachedContactInfo> = {};
      let hasNew = false;

      const record = (c: Contact) => {
        if (!canEmailContact(c) || !c.email) return;
        const email = c.email.trim();
        const key = email.toLowerCase();
        if (seen.has(key)) return;
        seen.add(key);
        const nextLabel = c.name?.trim() || email;
        const existing = prev[key];
        if (
          !existing ||
          existing.id !== c._id ||
          existing.label !== nextLabel ||
          existing.email !== email
        ) {
          updates[key] = { id: c._id, label: nextLabel, email };
          hasNew = true;
        }
      };

      if (selected) record(selected);
      for (const c of contacts) record(c);

      return hasNew ? { ...prev, ...updates } : prev;
    });
  }, [contacts, selected]);

  const primaryEmail =
    selected && canEmailContact(selected) ? selected.email?.trim() : undefined;

  const effectiveEmails = useMemo(
    () =>
      normalizeRecipientList(primaryEmail ? [primaryEmail, ...emails] : emails),
    [primaryEmail, emails],
  );

  // Results for a query the user has already moved past are not an answer
  // about that query — offering "add this address" before the search that
  // would find it has landed is exactly the wrong moment.
  const isBusy = isLoading || typed !== debounced;

  const canWriteContacts = ability.can('write', 'knowledgeWrite');
  const wanted = typed.toLowerCase();
  const alreadySelected = effectiveEmails.some(
    (email) => email.toLowerCase() === wanted,
  );
  const contactMatchExists = contacts.some(
    (c) => c.email?.trim().toLowerCase() === wanted,
  );
  const offerDirect =
    !isBusy &&
    wanted !== '' &&
    isValidRecipientEmail(typed) &&
    !alreadySelected &&
    !contactMatchExists;
  const offerCreate = canWriteContacts && offerDirect;

  const options = useMemo<MultiSelectOption[]>(() => {
    const rows: MultiSelectOption[] = [];
    const seen = new Set<string>();
    for (const contact of contacts) {
      if (!canEmailContact(contact) || !contact.email) continue;
      const trimmed = contact.email.trim();
      const key = trimmed.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push(toOption(contact));
    }
    if (offerDirect) {
      rows.push({
        value: `${USE_EMAIL_PREFIX}${typed}`,
        label: t('compose.useEmail', { email: typed }),
        alwaysVisible: true,
        hideCheckbox: true,
        group: 'direct',
      });
    }
    if (offerCreate) {
      rows.push({
        value: `${CREATE_PREFIX}${typed}`,
        label: t('compose.addContact', { email: typed }),
        alwaysVisible: true,
        hideCheckbox: true,
        group: 'create',
      });
    }
    return rows;
  }, [contacts, offerDirect, offerCreate, typed, t]);

  const contactIdByEmail = useMemo(() => {
    const map = new Map<string, string>();
    for (const [key, info] of Object.entries(contactCache)) {
      map.set(key, info.id);
    }
    for (const c of contacts) {
      if (canEmailContact(c) && c.email) {
        map.set(c.email.trim().toLowerCase(), c._id);
      }
    }
    if (selected && canEmailContact(selected) && selected.email) {
      map.set(selected.email.trim().toLowerCase(), selected._id);
    }
    return map;
  }, [contactCache, contacts, selected]);

  const resolveSelectedOption = useCallback(
    (email: string): MultiSelectOption => {
      const key = email.trim().toLowerCase();
      if (
        selected &&
        canEmailContact(selected) &&
        selected.email?.trim().toLowerCase() === key
      ) {
        return toOption(selected);
      }
      const inList = contacts.find(
        (c) => canEmailContact(c) && c.email?.trim().toLowerCase() === key,
      );
      if (inList) return toOption(inList);
      const cached = contactCache[key];
      if (cached) {
        return {
          value: email,
          label: cached.label,
          ...(cached.label !== cached.email
            ? { description: cached.email }
            : {}),
        };
      }
      return { value: email, label: email };
    },
    [selected, contacts, contactCache],
  );

  const emptyText = isBusy
    ? t('compose.contactsLoading')
    : typed === ''
      ? t('compose.noContacts')
      : canWriteContacts && !isValidRecipientEmail(typed)
        ? t('compose.noContactsFoundAddHint', { query: typed })
        : t('compose.noContactsFound', { query: typed });

  const syncPrimaryContact = useCallback(
    (nextEmails: string[]) => {
      if (!onPrimaryContactIdChange) return;
      if (primaryContactId) {
        const stillHasPrimary =
          primaryEmail !== undefined &&
          nextEmails.some(
            (e) => e.toLowerCase() === primaryEmail.toLowerCase(),
          );
        if (stillHasPrimary) return;
      }
      for (const email of nextEmails) {
        const matchedId = contactIdByEmail.get(email.toLowerCase());
        if (matchedId) {
          if (matchedId !== primaryContactId) {
            onPrimaryContactIdChange(matchedId);
          }
          return;
        }
      }
      if (primaryContactId) {
        onPrimaryContactIdChange('');
      }
    },
    [
      onPrimaryContactIdChange,
      primaryContactId,
      primaryEmail,
      contactIdByEmail,
    ],
  );

  const handleValueChange = useCallback(
    (next: string[]) => {
      const addedCreate = next.find((item) => item.startsWith(CREATE_PREFIX));
      if (addedCreate !== undefined) {
        restoreFocusRef.current = document.getElementById(triggerId);
        setOpen(false);
        setAddEmail(addedCreate.slice(CREATE_PREFIX.length));
        return;
      }

      const addedDirect = next.find((item) =>
        item.startsWith(USE_EMAIL_PREFIX),
      );
      if (addedDirect !== undefined) {
        const directEmail = addedDirect.slice(USE_EMAIL_PREFIX.length);
        const updated = normalizeRecipientList([
          ...effectiveEmails,
          directEmail,
        ]);
        onEmailsChange(updated);
        syncPrimaryContact(updated);
        return;
      }

      const normalized = normalizeRecipientList(next);
      onEmailsChange(normalized);
      syncPrimaryContact(normalized);
    },
    [effectiveEmails, onEmailsChange, syncPrimaryContact, triggerId],
  );

  const handleContactCreated = useCallback(
    (contactId: string) => {
      const email = addEmail?.trim();
      if (email) {
        const key = email.toLowerCase();
        setContactCache((prev) => ({
          ...prev,
          [key]: prev[key] ?? { id: contactId, label: email, email },
        }));
        const updated = normalizeRecipientList([...effectiveEmails, email]);
        onEmailsChange(updated);
      }
      if (onPrimaryContactIdChange && !primaryContactId) {
        onPrimaryContactIdChange(contactId);
      }
    },
    [
      addEmail,
      effectiveEmails,
      onEmailsChange,
      onPrimaryContactIdChange,
      primaryContactId,
    ],
  );

  /**
   * The create was refused because the address is already taken — by a row
   * the search did not answer with (a contact added since, most likely by
   * someone else). Find it and use it rather than dead-ending on a toast.
   */
  const handleDuplicateEmail = useCallback(
    async (email: string): Promise<string | null> => {
      const address = email.trim().toLowerCase();
      try {
        await queryClient.invalidateQueries({
          queryKey: backendEntityPrefix(organizationId, 'contact'),
        });
        const rows = await ensureAdaptedQueryData(
          queryClient,
          'contacts/queries:listContacts',
          { organizationId, search: address },
        );
        const match = rows.find(
          (row) => row.email?.trim().toLowerCase() === address,
        );
        if (match === undefined) return null;
        toast({
          title: t('compose.contactExistsSelected'),
          variant: 'success',
        });
        return match._id;
      } catch (lookupError) {
        console.error('Failed to resolve the existing contact:', lookupError);
        return null;
      }
    },
    [queryClient, organizationId, t],
  );

  const effectiveLabel = label ?? t('compose.to');
  const effectivePlaceholder = placeholder ?? t('compose.toPlaceholder');

  return (
    <>
      <MultiSelect
        id={triggerId}
        label={effectiveLabel}
        labelAction={labelAction}
        required={required}
        value={effectiveEmails}
        onValueChange={handleValueChange}
        onSearchChange={setQuery}
        clearSearchOnToggle
        open={open}
        onOpenChange={setOpen}
        options={options}
        resolveSelectedOption={resolveSelectedOption}
        disabled={disabled}
        error={error}
        placeholder={effectivePlaceholder}
        searchPlaceholder={t('compose.searchRecipients')}
        emptyText={emptyText}
        chipsMaxHeightClassName="max-h-28"
        removeChipLabel={(option) =>
          t('compose.removeRecipient', { recipient: option.label })
        }
        aria-label={effectiveLabel}
      />

      {addEmail !== null && (
        <ContactCreateDialog
          isOpen
          organizationId={organizationId}
          initialEmail={addEmail}
          onClose={() => setAddEmail(null)}
          onCreated={handleContactCreated}
          onDuplicateEmail={handleDuplicateEmail}
          restoreFocusRef={restoreFocusRef}
        />
      )}
    </>
  );
}
