import type { Meta, StoryObj } from '@storybook/react';
import { fn, mocked } from 'storybook/test';

import type { ItemOf } from '@/app/lib/backend/contract';

import {
  useCreateEmailSender,
  useDeleteEmailSender,
  useEmailSenders,
  useVerifyEmailSender,
} from '../hooks/email-senders';
import { EmailSendersSection } from './email-senders-section';

type CredentialRow = ItemOf<'connector_credentials/queries:listCredentials'>;
type EmailSenderItem = ItemOf<'conversations/queries:listEmailSenders'>;

const smtpCredential: CredentialRow = {
  id: 'cred_activ_resend',
  name: 'Activ Mail (Resend)',
  connectorSlug: 'imap-smtp',
  authMethod: 'basic',
  status: 'active',
  isDefault: false,
  createdAt: Date.parse('2026-12-14T10:00:00Z'),
  updatedAt: Date.parse('2026-12-14T10:00:00Z'),
  config: {
    smtpHost: 'smtp.resend.com',
    smtpPort: 587,
  },
};

const sampleSenders: EmailSenderItem[] = [
  {
    id: 'sender_domain_activ',
    organizationId: 'org_activ',
    credentialId: 'cred_activ_resend',
    credentialName: 'Activ Mail (Resend)',
    credentialFromAddress: null,
    kind: 'domain',
    value: 'activ.ng',
    displayName: null,
    minRole: 'member',
    verificationStatus: 'verified',
    verificationError: null,
    verifiedAtMs: Date.parse('2026-12-14T10:05:00Z'),
    createdBy: 'user_israel',
    createdAtMs: Date.parse('2026-12-14T10:00:00Z'),
    updatedAtMs: Date.parse('2026-12-14T10:05:00Z'),
  },
  {
    id: 'sender_addr_admin',
    organizationId: 'org_activ',
    credentialId: 'cred_activ_resend',
    credentialName: 'Activ Mail (Resend)',
    credentialFromAddress: null,
    kind: 'address',
    value: 'admin@activ.ng',
    displayName: 'Activ Admin',
    minRole: 'admin',
    verificationStatus: 'verified',
    verificationError: null,
    verifiedAtMs: Date.parse('2026-12-14T10:06:00Z'),
    createdBy: 'user_israel',
    createdAtMs: Date.parse('2026-12-14T10:01:00Z'),
    updatedAtMs: Date.parse('2026-12-14T10:06:00Z'),
  },
  {
    id: 'sender_domain_billing',
    organizationId: 'org_activ',
    credentialId: 'cred_activ_resend',
    credentialName: 'Activ Mail (Resend)',
    credentialFromAddress: null,
    kind: 'domain',
    value: 'billing.activ.ng',
    displayName: null,
    minRole: 'admin',
    verificationStatus: 'failed',
    verificationError:
      'No SPF TXT record (v=spf1) found on billing.activ.ng or send.billing.activ.ng',
    verifiedAtMs: null,
    createdBy: 'user_israel',
    createdAtMs: Date.parse('2026-12-14T10:02:00Z'),
    updatedAtMs: Date.parse('2026-12-14T10:07:00Z'),
  },
];

const meta: Meta<typeof EmailSendersSection> = {
  title: 'Settings/Connectors/EmailSenders',
  component: EmailSendersSection,
  tags: ['autodocs'],
  parameters: {
    layout: 'padded',
  },
  decorators: [
    (Story) => (
      <div className="mx-auto max-w-4xl">
        <Story />
      </div>
    ),
  ],
  args: {
    organizationId: 'org_activ',
    credentials: [smtpCredential],
  },
  beforeEach() {
    mocked(useEmailSenders, { partial: true }).mockReturnValue({
      data: sampleSenders,
      isLoading: false,
      isError: false,
    });
    mocked(useCreateEmailSender, { partial: true }).mockReturnValue({
      mutate: fn(),
      isPending: false,
    });
    mocked(useVerifyEmailSender, { partial: true }).mockReturnValue({
      mutate: fn(),
      isPending: false,
    });
    mocked(useDeleteEmailSender, { partial: true }).mockReturnValue({
      mutate: fn(),
      isPending: false,
    });
  },
};

export default meta;
type Story = StoryObj<typeof EmailSendersSection>;

export const Configured: Story = {};

export const ConfiguredDark: Story = {
  parameters: {
    themes: { themeOverride: 'dark' },
  },
};

export const NoSmtpCredential: Story = {
  args: {
    credentials: [],
  },
  beforeEach() {
    mocked(useEmailSenders, { partial: true }).mockReturnValue({
      data: [],
      isLoading: false,
      isError: false,
    });
  },
};
