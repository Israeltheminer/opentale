import { useBackendQuery } from '@/app/hooks/use-backend-query';
import type { ItemOf } from '@/app/lib/backend/contract';

export type AvailableEmailSenderOption =
  ItemOf<'conversations/queries:availableEmailSenders'>;

const EMPTY_SENDERS: AvailableEmailSenderOption[] = [];

export function useAvailableEmailSenders(organizationId: string): {
  senders: AvailableEmailSenderOption[];
  isLoading: boolean;
  error: unknown;
  retry: () => void;
} {
  const { data, isLoading, error, refetch } = useBackendQuery(
    'conversations/queries:availableEmailSenders',
    organizationId ? { organizationId } : 'skip',
  );
  return {
    senders: data ?? EMPTY_SENDERS,
    isLoading,
    error,
    retry: () => {
      void refetch();
    },
  };
}
