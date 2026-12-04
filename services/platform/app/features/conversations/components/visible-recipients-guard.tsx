'use client';

import { Alert } from '@tale/ui/alert';
import { Button } from '@tale/ui/button';
import { Dialog } from '@tale/ui/dialog/dialog';
import { Row, Stack } from '@tale/ui/layout';
import { Text } from '@tale/ui/text';
import { AlertTriangle } from 'lucide-react';

import { useT } from '@/lib/i18n/client';
import { normalizeRecipientList } from '@/lib/shared/conversations/recipients';

/** Number of visible To/CC recipients that triggers privacy guardrails. */
export const VISIBLE_RECIPIENTS_GUARD_THRESHOLD = 2;

const PREVIEW_LIMIT = 5;

export type VisibleRecipientsGuardDecision =
  | 'cancel'
  | 'move-to-bcc'
  | 'confirm';

/** Deduplicated list of addresses visible to every recipient (`To` + `CC`). */
export function visibleRecipientList(
  to: ReadonlyArray<string>,
  cc: ReadonlyArray<string>,
): string[] {
  return normalizeRecipientList([...to, ...cc]);
}

/**
 * Move all external `To` and `CC` addresses into `BCC` so recipients cannot see
 * each other's email addresses, placing `selfAddress` (when provided) in `To`.
 */
export function moveVisibleToBcc({
  to,
  cc,
  bcc,
  selfAddress,
}: {
  to: ReadonlyArray<string>;
  cc: ReadonlyArray<string>;
  bcc: ReadonlyArray<string>;
  selfAddress?: string;
}): { to: string[]; cc: string[]; bcc: string[] } {
  const self = selfAddress?.trim() ?? '';
  const selfLower = self.toLowerCase();
  const moved = normalizeRecipientList([...to, ...cc]).filter(
    (address) => !selfLower || address.toLowerCase() !== selfLower,
  );
  return {
    to: self ? [self] : [],
    cc: [],
    bcc: normalizeRecipientList([...bcc, ...moved]),
  };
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
  onMoveToBcc?: () => void;
  disabled?: boolean;
  compact?: boolean;
}

/**
 * Proactive inline warning shown whenever 2+ addresses are placed in visible
 * `To` or `CC` fields, with a one-click action to move them into `BCC`.
 */
export function VisibleRecipientsBanner({
  to,
  cc,
  onMoveToBcc,
  disabled,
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
      description={
        <Stack gap={2}>
          <span>{t('compose.visibleRecipientsWarning.bannerDescription')}</span>
          {onMoveToBcc && (
            <div>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={disabled}
                onClick={onMoveToBcc}
              >
                {t('compose.visibleRecipientsWarning.moveToBcc')}
              </Button>
            </div>
          )}
        </Stack>
      }
    />
  );
}

export interface VisibleRecipientsGuardDialogProps {
  open: boolean;
  to: ReadonlyArray<string>;
  cc: ReadonlyArray<string>;
  bcc: ReadonlyArray<string>;
  onCancel: () => void;
  onConfirm: () => void;
  onMoveToBcc?: () => void;
}

/**
 * Pre-send confirmation dialog shown when sending to 2+ visible (`To`/`CC`)
 * recipients so accidental group leaks are caught before delivery starts.
 */
export function VisibleRecipientsGuardDialog({
  open,
  to,
  cc,
  bcc,
  onCancel,
  onConfirm,
  onMoveToBcc,
}: VisibleRecipientsGuardDialogProps) {
  const { t } = useT('conversations');

  const visible = visibleRecipientList(to, cc);
  const moreLabel = (remaining: number) =>
    t('compose.visibleRecipientsWarning.moreCount', { count: remaining });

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
          {onMoveToBcc && (
            <Button type="button" variant="secondary" onClick={onMoveToBcc}>
              {t('compose.visibleRecipientsWarning.moveToBcc')}
            </Button>
          )}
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
        {to.length > 0 && (
          <Text variant="muted" className="text-xs break-words">
            <span className="text-foreground font-medium">
              {t('message.toLabel')}
            </span>{' '}
            {summarizeAddresses(to, moreLabel)}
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
        {bcc.length > 0 && (
          <Text variant="muted" className="text-xs">
            <span className="text-foreground font-medium">
              {t('message.bccLabel')}
            </span>{' '}
            {t('compose.visibleRecipientsWarning.bccHidden', {
              count: bcc.length,
            })}
          </Text>
        )}
      </Stack>
    </Dialog>
  );
}
