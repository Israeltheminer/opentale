'use client';

import { Button } from '@tale/ui/button';
import { Row, Stack } from '@tale/ui/layout';
import { Text } from '@tale/ui/text';
import { useMemo } from 'react';

import { useT } from '@/lib/i18n/client';
import { normalizeRecipientList } from '@/lib/shared/conversations/recipients';

import { ContactRecipientPicker } from './contact-recipient-picker';
import { VisibleRecipientsBanner } from './visible-recipients-guard';

export interface ReplyRecipientsBarProps {
  organizationId: string;
  to: ReadonlyArray<string>;
  cc: ReadonlyArray<string>;
  onToChange: (next: string[]) => void;
  onCcChange: (next: string[]) => void;
  /** Extra thread To addresses not already in `to` or the org mailbox. */
  replyAllToAddresses?: ReadonlyArray<string>;
  /** Additional thread CC (and leftover) participants not already in CC. */
  replyAllAddresses: ReadonlyArray<string>;
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
  disabled?: boolean;
}

/**
 * Compact recipient strip above the reply composer. Stays a single summary
 * line by default (with quick **Reply all** and **Edit** triggers) and expands
 * into To / CC {@link ContactRecipientPicker} fields on demand so 1:1 replies
 * keep their minimal footprint. Extra To addresses become Bcc on send; there
 * is no Bcc field.
 */
export function ReplyRecipientsBar({
  organizationId,
  to,
  cc,
  onToChange,
  onCcChange,
  replyAllToAddresses = [],
  replyAllAddresses,
  expanded,
  onExpandedChange,
  disabled,
}: ReplyRecipientsBarProps) {
  const { t } = useT('conversations');

  const ccLower = useMemo(
    () => new Set(cc.map((address) => address.trim().toLowerCase())),
    [cc],
  );
  const toLower = useMemo(
    () => new Set(to.map((address) => address.trim().toLowerCase())),
    [to],
  );
  const hasPendingReplyAll = useMemo(
    () =>
      replyAllToAddresses.some(
        (address) => !toLower.has(address.trim().toLowerCase()),
      ) ||
      replyAllAddresses.some(
        (address) => !ccLower.has(address.trim().toLowerCase()),
      ),
    [replyAllToAddresses, replyAllAddresses, toLower, ccLower],
  );

  const handleReplyAll = () => {
    onToChange(normalizeRecipientList([...to, ...replyAllToAddresses]));
    onCcChange(normalizeRecipientList([...cc, ...replyAllAddresses]));
    onExpandedChange(true);
  };

  if (!expanded) {
    return (
      <Stack gap={2}>
        <Row
          align="center"
          justify="between"
          gap={2}
          className="flex-wrap px-1 text-xs"
        >
          <Row align="center" gap={2} className="min-w-0 flex-1 flex-wrap">
            {to.length > 0 && (
              <Text variant="muted" className="truncate text-xs">
                <span className="font-medium">{t('message.toLabel')}</span>{' '}
                {to.join(', ')}
              </Text>
            )}
            {cc.length > 0 && (
              <Text variant="muted" className="truncate text-xs">
                <span className="font-medium">{t('message.ccLabel')}</span>{' '}
                {cc.join(', ')}
              </Text>
            )}
          </Row>
          <Row align="center" gap={1} className="shrink-0">
            {hasPendingReplyAll && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="text-muted-foreground hover:text-foreground h-6 px-2 text-xs"
                disabled={disabled}
                onClick={handleReplyAll}
              >
                {t('compose.replyAll')}
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="text-muted-foreground hover:text-foreground h-6 px-2 text-xs"
              disabled={disabled}
              aria-expanded={false}
              onClick={() => onExpandedChange(true)}
            >
              {t('compose.editRecipients')}
            </Button>
          </Row>
        </Row>
        <VisibleRecipientsBanner to={to} cc={cc} compact />
      </Stack>
    );
  }

  return (
    <Stack
      gap={3}
      className="border-border bg-muted/20 rounded-xl border p-3"
      role="region"
      aria-label={t('compose.replyRecipients')}
    >
      <Row align="center" justify="between" gap={2}>
        <Text variant="label" className="text-xs">
          {t('compose.replyRecipients')}
        </Text>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="text-muted-foreground hover:text-foreground h-6 px-2 text-xs"
          disabled={disabled}
          aria-expanded
          onClick={() => onExpandedChange(false)}
        >
          {t('compose.doneEditingRecipients')}
        </Button>
      </Row>

      <ContactRecipientPicker
        organizationId={organizationId}
        required
        emails={to}
        onEmailsChange={onToChange}
        disabled={disabled}
      />

      <ContactRecipientPicker
        organizationId={organizationId}
        label={t('compose.cc')}
        placeholder={t('compose.ccPlaceholder')}
        emails={cc}
        onEmailsChange={onCcChange}
        disabled={disabled}
      />

      <VisibleRecipientsBanner to={to} cc={cc} compact />
    </Stack>
  );
}
