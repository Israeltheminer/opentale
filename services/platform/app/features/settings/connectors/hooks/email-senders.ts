import { useBackendMutation } from '@/app/hooks/use-backend-mutation';
import { useBackendQuery } from '@/app/hooks/use-backend-query';
import { failureDetail } from '@/app/lib/backend/adapters';
import { useT } from '@/lib/i18n/client';

export function useEmailSenders(organizationId: string, enabled = true) {
  return useBackendQuery(
    'conversations/queries:listEmailSenders',
    enabled && organizationId ? { organizationId } : 'skip',
  );
}

export function useCreateEmailSender() {
  const { t } = useT('settings');
  return useBackendMutation('conversations/mutations:createEmailSender', {
    errorToast: {
      title: t('connectors.emailSenders.createFailed'),
      description: failureDetail,
    },
  });
}

export function useVerifyEmailSender() {
  const { t } = useT('settings');
  return useBackendMutation('conversations/mutations:verifyEmailSender', {
    errorToast: {
      title: t('connectors.emailSenders.verifyFailed'),
      description: failureDetail,
    },
  });
}

export function useDeleteEmailSender() {
  const { t } = useT('settings');
  return useBackendMutation('conversations/mutations:deleteEmailSender', {
    errorToast: {
      title: t('connectors.emailSenders.deleteFailed'),
      description: failureDetail,
    },
  });
}
