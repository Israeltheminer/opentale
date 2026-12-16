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
import { useMembers } from '@/app/features/settings/organization/hooks/queries';
import type { ItemOf } from '@/app/lib/backend/contract';
import { useT } from '@/lib/i18n/client';

import {
  useCreateEmailSender,
  useDeleteEmailSender,
  useEmailSenders,
  useVerifyEmailSender,
} from '../hooks/email-senders';

type CredentialRow = ItemOf<'connector_credentials/queries:listCredentials'>;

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
  const { members } = useMembers(organizationId);
  const createSender = useCreateEmailSender();
  const verifySender = useVerifyEmailSender();
  const deleteSender = useDeleteEmailSender();

  const [kind, setKind] = useState<'domain' | 'address'>('domain');
  const [value, setValue] = useState('');
  const [credentialId, setCredentialId] = useState('');
  const [assignee, setAssignee] = useState('__org__');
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

  const memberByUserId = useMemo(
    () => new Map((members ?? []).map((member) => [member.userId, member])),
    [members],
  );

  const assigneeOptions = useMemo<SearchableSelectOption[]>(
    () => [
      { value: '__org__', label: t('connectors.emailSenders.assignOrg') },
      ...(members ?? []).map((member) => ({
        value: member.userId,
        label: member.displayName || member.email || member.userId,
        description:
          member.displayName && member.email ? member.email : undefined,
      })),
    ],
    [members, t],
  );

  const handleAdd = (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = value.trim();
    if (!trimmed || !credentialId) return;
    const isAssignedMember = kind === 'address' && assignee !== '__org__';
    createSender.mutate(
      {
        organizationId,
        credentialId,
        kind,
        value: trimmed,
        scope: isAssignedMember ? 'self' : 'org',
        ...(isAssignedMember ? { ownerUserId: assignee } : {}),
      },
      {
        onSuccess: () => {
          setValue('');
          setAssignee('__org__');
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
                      if (next === 'domain') setAssignee('__org__');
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
                    label={t('connectors.emailSenders.assignLabel')}
                    value={assignee}
                    onValueChange={(next) => setAssignee(next || '__org__')}
                    options={assigneeOptions}
                    aria-label={t('connectors.emailSenders.assignLabel')}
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
                        : sender.scope === 'self'
                          ? t('connectors.emailSenders.assignedHint', {
                              member: (() => {
                                const assignedMember = sender.ownerUserId
                                  ? memberByUserId.get(sender.ownerUserId)
                                  : undefined;
                                return (
                                  assignedMember?.displayName ||
                                  assignedMember?.email ||
                                  sender.ownerUserId ||
                                  t(
                                    'connectors.emailSenders.assignedMemberFallback',
                                  )
                                );
                              })(),
                            })
                          : t('connectors.emailSenders.sharedHint')}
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
