'use client';

import { Alert } from '@tale/ui/alert';
import { Badge } from '@tale/ui/badge';
import { Button } from '@tale/ui/button';
import { Input } from '@tale/ui/input';
import { Row, Stack } from '@tale/ui/layout';
import {
  SearchableSelect,
  type SearchableSelectOption,
} from '@tale/ui/searchable-select';
import { Text } from '@tale/ui/text';
import { toast } from '@tale/ui/use-toast';
import { CheckCircle2, MailCheck, RefreshCw, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';

import { SettingsSection } from '@/app/features/settings/components/settings-section';
import type { ItemOf } from '@/app/lib/backend/contract';
import { useT } from '@/lib/i18n/client';

import {
  useCreateEmailSender,
  useDeleteEmailSender,
  useEmailSenders,
  useVerifyEmailSender,
} from '../hooks/email-senders';

type CredentialRow = ItemOf<'connector_credentials/queries:listCredentials'>;
type MinRole = 'owner' | 'admin' | 'editor' | 'member';

function isMinRole(value: string): value is MinRole {
  return (
    value === 'owner' ||
    value === 'admin' ||
    value === 'editor' ||
    value === 'member'
  );
}

export function EmailSendersSection({
  organizationId,
  credentials,
}: {
  organizationId: string;
  credentials: CredentialRow[];
}) {
  const { t } = useT('settings');
  const smtpCredentials = useMemo(
    () =>
      credentials.filter(
        (cred) =>
          cred.connectorSlug === 'imap-smtp' && cred.status === 'active',
      ),
    [credentials],
  );
  const sendersQuery = useEmailSenders(organizationId);
  const createSender = useCreateEmailSender();
  const verifySender = useVerifyEmailSender();
  const deleteSender = useDeleteEmailSender();

  const [kind, setKind] = useState<'domain' | 'address'>('domain');
  const [value, setValue] = useState('');
  const [credentialId, setCredentialId] = useState('');
  const [minRole, setMinRole] = useState<MinRole>('admin');
  const [verifyingId, setVerifyingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  useEffect(() => {
    if (
      credentialId === '' &&
      smtpCredentials.length > 0 &&
      smtpCredentials[0]
    ) {
      setCredentialId(smtpCredentials[0].id);
    } else if (
      credentialId !== '' &&
      !smtpCredentials.some((c) => c.id === credentialId)
    ) {
      setCredentialId(smtpCredentials[0]?.id ?? '');
    }
  }, [credentialId, smtpCredentials]);

  const kindOptions = useMemo<SearchableSelectOption[]>(
    () => [
      { value: 'domain', label: t('connectors.emailSenders.kindDomain') },
      { value: 'address', label: t('connectors.emailSenders.kindAddress') },
    ],
    [t],
  );

  const credentialOptions = useMemo<SearchableSelectOption[]>(
    () =>
      smtpCredentials.map((cred) => ({
        value: cred.id,
        label: cred.name,
        description:
          typeof cred.config?.fromAddress === 'string'
            ? cred.config.fromAddress
            : undefined,
      })),
    [smtpCredentials],
  );

  const minRoleOptions = useMemo<SearchableSelectOption[]>(
    () => [
      { value: 'owner', label: t('connectors.emailSenders.minRole.owner') },
      { value: 'admin', label: t('connectors.emailSenders.minRole.admin') },
      { value: 'editor', label: t('connectors.emailSenders.minRole.editor') },
      { value: 'member', label: t('connectors.emailSenders.minRole.member') },
    ],
    [t],
  );

  const handleAdd = (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = value.trim();
    if (!trimmed || !credentialId) return;
    createSender.mutate(
      {
        organizationId,
        credentialId,
        kind,
        value: trimmed,
        ...(kind === 'address' ? { minRole } : {}),
      },
      {
        onSuccess: () => {
          setValue('');
          setMinRole('admin');
          toast({
            title: t('connectors.emailSenders.created'),
            variant: 'success',
          });
        },
      },
    );
  };

  const handleVerify = (senderId: string) => {
    setVerifyingId(senderId);
    verifySender.mutate(
      { organizationId, senderId },
      {
        onSuccess: (updated) => {
          toast({
            title:
              updated.verificationStatus === 'verified'
                ? t('connectors.emailSenders.verifiedToast')
                : t('connectors.emailSenders.verificationFailedToast'),
            variant:
              updated.verificationStatus === 'verified' ? 'success' : 'warning',
          });
        },
        onSettled: () => setVerifyingId(null),
      },
    );
  };

  const handleDelete = (senderId: string) => {
    setDeletingId(senderId);
    deleteSender.mutate(
      { organizationId, senderId },
      {
        onSuccess: () => {
          toast({
            title: t('connectors.emailSenders.deleted'),
            variant: 'success',
          });
        },
        onSettled: () => setDeletingId(null),
      },
    );
  };

  const senders = sendersQuery.data ?? [];

  return (
    <SettingsSection
      title={t('connectors.emailSenders.title')}
      description={t('connectors.emailSenders.description')}
    >
      <Stack gap={4}>
        {sendersQuery.isError && (
          <Alert
            variant="destructive"
            title={t('connectors.emailSenders.loadFailed')}
          />
        )}

        {smtpCredentials.length === 0 ? (
          <Alert
            variant="info"
            title={t('connectors.emailSenders.noSmtpCredential')}
          />
        ) : (
          <form onSubmit={handleAdd}>
            <div className="border-border bg-card rounded-lg border p-4">
              <div
                className={
                  kind === 'address'
                    ? 'grid gap-3 sm:grid-cols-2 lg:grid-cols-4'
                    : 'grid gap-3 sm:grid-cols-3'
                }
              >
                <SearchableSelect
                  label={t('connectors.emailSenders.kindLabel')}
                  value={kind}
                  onValueChange={(next) => {
                    if (next === 'domain' || next === 'address') {
                      setKind(next);
                      if (next === 'domain') setMinRole('admin');
                    }
                  }}
                  options={kindOptions}
                  aria-label={t('connectors.emailSenders.kindLabel')}
                />
                <Input
                  label={t('connectors.emailSenders.valueLabel')}
                  value={value}
                  onChange={(e) => setValue(e.target.value)}
                  placeholder={
                    kind === 'domain'
                      ? t('connectors.emailSenders.domainPlaceholder')
                      : t('connectors.emailSenders.addressPlaceholder')
                  }
                  disabled={createSender.isPending}
                />
                {kind === 'address' && (
                  <SearchableSelect
                    label={t('connectors.emailSenders.minRoleLabel')}
                    value={minRole}
                    onValueChange={(next) => {
                      if (isMinRole(next)) setMinRole(next);
                    }}
                    options={minRoleOptions}
                    aria-label={t('connectors.emailSenders.minRoleLabel')}
                  />
                )}
                <SearchableSelect
                  label={t('connectors.emailSenders.credentialLabel')}
                  value={credentialId || null}
                  onValueChange={(next) => setCredentialId(next)}
                  options={credentialOptions}
                  placeholder={t(
                    'connectors.emailSenders.credentialPlaceholder',
                  )}
                  aria-label={t('connectors.emailSenders.credentialLabel')}
                />
              </div>
              <Row justify="end" className="mt-3">
                <Button
                  type="submit"
                  size="sm"
                  icon={MailCheck}
                  disabled={
                    createSender.isPending || !value.trim() || !credentialId
                  }
                >
                  {createSender.isPending
                    ? t('connectors.emailSenders.adding')
                    : t('connectors.emailSenders.add')}
                </Button>
              </Row>
            </div>
          </form>
        )}

        {senders.length === 0 && !sendersQuery.isLoading ? (
          <Text variant="muted" className="text-sm">
            {t('connectors.emailSenders.empty')}
          </Text>
        ) : (
          <div className="border-border divide-border divide-y rounded-lg border">
            {senders.map((sender) => {
              const isVerifying =
                verifyingId === sender.id && verifySender.isPending;
              const isDeleting =
                deletingId === sender.id && deleteSender.isPending;
              const badgeVariant =
                sender.verificationStatus === 'verified'
                  ? 'green'
                  : sender.verificationStatus === 'failed'
                    ? 'destructive'
                    : 'yellow';
              return (
                <div
                  key={sender.id}
                  className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3"
                >
                  <Stack gap={1} className="min-w-0 flex-1 basis-56">
                    <Row align="center" gap={2} className="flex-wrap">
                      <Text variant="label" className="truncate">
                        {sender.value}
                      </Text>
                      <Badge variant="outline">
                        {sender.kind === 'domain'
                          ? t('connectors.emailSenders.kindDomain')
                          : t('connectors.emailSenders.kindAddress')}
                      </Badge>
                      <Badge
                        variant={badgeVariant}
                        icon={
                          sender.verificationStatus === 'verified'
                            ? CheckCircle2
                            : undefined
                        }
                      >
                        {t(
                          `connectors.emailSenders.status.${sender.verificationStatus}`,
                        )}
                      </Badge>
                    </Row>
                    <Text variant="muted" className="text-xs">
                      {sender.kind === 'domain'
                        ? t('connectors.emailSenders.domainHint', {
                            domain: sender.value,
                          })
                        : t('connectors.emailSenders.sharedRoleHint', {
                            role: t(
                              `connectors.emailSenders.minRole.${sender.minRole}`,
                            ),
                          })}
                      {sender.credentialName
                        ? ` · ${sender.credentialName}`
                        : ''}
                    </Text>
                    {sender.verificationStatus === 'failed' &&
                      sender.verificationError && (
                        <Text variant="caption" className="text-destructive">
                          {sender.verificationError}
                        </Text>
                      )}
                  </Stack>
                  <Row align="center" gap={2} className="ml-auto shrink-0">
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      icon={RefreshCw}
                      disabled={isVerifying || isDeleting}
                      onClick={() => handleVerify(sender.id)}
                    >
                      {isVerifying
                        ? t('connectors.emailSenders.verifying')
                        : t('connectors.emailSenders.verify')}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      icon={Trash2}
                      disabled={isVerifying || isDeleting}
                      onClick={() => handleDelete(sender.id)}
                      aria-label={t('connectors.emailSenders.delete')}
                    >
                      {t('connectors.emailSenders.delete')}
                    </Button>
                  </Row>
                </div>
              );
            })}
          </div>
        )}
      </Stack>
    </SettingsSection>
  );
}
