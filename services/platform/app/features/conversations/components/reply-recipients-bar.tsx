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
  bcc: ReadonlyArray<string>;
  onToChange: (next: string[]) => void;
  onCcChange: (next: string[]) => void;
  onBccChange: (next: string[]) => void;
  onMoveToBcc?: () => void;
  /** Additional thread participants (To/CC) not already in `to` or the org mailbox. */
  replyAllAddresses: ReadonlyArray<string>;
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
  disabled?: boolean;
}

/**
 * Compact recipient strip above the reply composer. Stays a single summary
 * line by default (with quick **Reply all** and **Edit** triggers) and expands
 * into To / CC / BCC {@link ContactRecipientPicker} fields on demand so
 * 1:1 replies keep their minimal footprint.
 */
export function ReplyRecipientsBar({
  organizationId,
  to,
  cc,
  bcc,
  onToChange,
  onCcChange,
  onBccChange,
  onMoveToBcc,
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
  const hasPendingReplyAll = useMemo(
    () =>
      replyAllAddresses.some(
        (address) => !ccLower.has(address.trim().toLowerCase()),
      ),
    [replyAllAddresses, ccLower],
  );

  const handleReplyAll = () => {
    const merged = normalizeRecipientList([...cc, ...replyAllAddresses]);
    onCcChange(merged);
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
            {bcc.length > 0 && (
              <Text variant="muted" className="truncate text-xs">
                <span className="font-medium">{t('message.bccLabel')}</span>{' '}
                {bcc.join(', ')}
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
        <VisibleRecipientsBanner
          to={to}
          cc={cc}
          onMoveToBcc={onMoveToBcc}
          disabled={disabled}
          compact
        />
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

      <ContactRecipientPicker
        organizationId={organizationId}
        label={t('compose.bcc')}
        placeholder={t('compose.bccPlaceholder')}
        emails={bcc}
        onEmailsChange={onBccChange}
        disabled={disabled}
      />

      <VisibleRecipientsBanner
        to={to}
        cc={cc}
        onMoveToBcc={onMoveToBcc}
        disabled={disabled}
        compact
      />
    </Stack>
  );
}
