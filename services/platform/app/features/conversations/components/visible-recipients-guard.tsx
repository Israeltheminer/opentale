'use client';

import { Alert } from '@tale/ui/alert';
import { Button } from '@tale/ui/button';
import { Dialog } from '@tale/ui/dialog/dialog';
import { Row, Stack } from '@tale/ui/layout';
import { Text } from '@tale/ui/text';
import { AlertTriangle } from 'lucide-react';

import { useT } from '@/lib/i18n/client';
import {
  normalizeRecipientList,
  visibleWireRecipients,
} from '@/lib/shared/conversations/recipients';

/** Number of wire-visible recipients that triggers privacy guardrails. */
export const VISIBLE_RECIPIENTS_GUARD_THRESHOLD = 2;

const PREVIEW_LIMIT = 5;

export type VisibleRecipientsGuardDecision = 'cancel' | 'confirm';

/**
 * Addresses that remain visible on the wire: first To + every Cc.
 * Extra To addresses become Bcc and do not count.
 */
export function visibleRecipientList(
  to: ReadonlyArray<string>,
  cc: ReadonlyArray<string>,
): string[] {
  return visibleWireRecipients(to, cc);
}

function summarizeAddresses(
  addresses: ReadonlyArray<string>,
  moreLabel: (remaining: number) => string,
): string {
  const normalized = normalizeRecipientList(addresses);
  if (normalized.length <= PREVIEW_LIMIT) return normalized.join(', ');
  const shown = normalized.slice(0, PREVIEW_LIMIT).join(', ');
  return `${shown} ${moreLabel(normalized.length - PREVIEW_LIMIT)}`;
}

export interface VisibleRecipientsBannerProps {
  to: ReadonlyArray<string>;
  cc: ReadonlyArray<string>;
  compact?: boolean;
}

/**
 * Proactive inline warning when 2+ addresses remain visible on the wire
 * (first To + Cc). Extra To addresses become Bcc and do not trigger it.
 */
export function VisibleRecipientsBanner({
  to,
  cc,
  compact = false,
}: VisibleRecipientsBannerProps) {
  const { t } = useT('conversations');
  const visible = visibleRecipientList(to, cc);
  if (visible.length < VISIBLE_RECIPIENTS_GUARD_THRESHOLD) return null;

  return (
    <Alert
      variant="warning"
      live="off"
      className={compact ? 'p-3' : undefined}
      title={t('compose.visibleRecipientsWarning.bannerTitle', {
        count: visible.length,
      })}
      description={t('compose.visibleRecipientsWarning.bannerDescription')}
    />
  );
}

export interface VisibleRecipientsGuardDialogProps {
  open: boolean;
  to: ReadonlyArray<string>;
  cc: ReadonlyArray<string>;
  onCancel: () => void;
  onConfirm: () => void;
}

/**
 * Pre-send confirmation when sending to 2+ wire-visible recipients (first To
 * + Cc). Extra To addresses are already Bcc on the wire and are not listed.
 */
export function VisibleRecipientsGuardDialog({
  open,
  to,
  cc,
  onCancel,
  onConfirm,
}: VisibleRecipientsGuardDialogProps) {
  const { t } = useT('conversations');

  const visible = visibleRecipientList(to, cc);
  const moreLabel = (remaining: number) =>
    t('compose.visibleRecipientsWarning.moreCount', { count: remaining });
  // Dialog shows the wire-visible To (first only) and Cc.
  const wireTo = normalizeRecipientList(to).slice(0, 1);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onCancel();
      }}
      size="md"
      icon={
        <AlertTriangle
          className="text-amber-600 dark:text-amber-500"
          aria-hidden="true"
        />
      }
      title={t('compose.visibleRecipientsWarning.dialogTitle', {
        count: visible.length,
      })}
      description={t('compose.visibleRecipientsWarning.dialogDescription', {
        count: visible.length,
      })}
      footer={
        <Row justify="end" gap={2} className="w-full flex-wrap">
          <Button type="button" variant="secondary" onClick={onCancel}>
            {t('compose.visibleRecipientsWarning.cancel')}
          </Button>
          <Button type="button" variant="warning" onClick={onConfirm}>
            {t('compose.visibleRecipientsWarning.sendAnyway')}
          </Button>
        </Row>
      }
    >
      <Stack
        gap={2}
        className="border-border bg-muted/40 rounded-lg border p-3 text-xs"
      >
        {wireTo.length > 0 && (
          <Text variant="muted" className="text-xs break-words">
            <span className="text-foreground font-medium">
              {t('message.toLabel')}
            </span>{' '}
            {summarizeAddresses(wireTo, moreLabel)}
          </Text>
        )}
        {cc.length > 0 && (
          <Text variant="muted" className="text-xs break-words">
            <span className="text-foreground font-medium">
              {t('message.ccLabel')}
            </span>{' '}
            {summarizeAddresses(cc, moreLabel)}
          </Text>
        )}
      </Stack>
    </Dialog>
  );
}
