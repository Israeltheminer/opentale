// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { checkAccessibility } from '@/tests/utils/a11y';
import { render, screen } from '@/tests/utils/render';

import { ReplyRecipientsBar } from './reply-recipients-bar';

vi.mock('./contact-recipient-picker', () => ({
  ContactRecipientPicker: ({
    label,
    emails,
    onEmailsChange,
  }: {
    label?: string;
    emails: readonly string[];
    onEmailsChange: (next: string[]) => void;
  }) => {
    const field = label ?? 'To';
    return (
      <div
        data-testid={`picker-${field.toLowerCase()}`}
        data-emails={JSON.stringify(emails)}
      >
        <span>{field}</span>
        <button
          type="button"
          onClick={() =>
            onEmailsChange([
              ...emails,
              `${field.toLowerCase()}-added@example.com`,
            ])
          }
        >
          Add {field}
        </button>
      </div>
    );
  },
}));

describe('ReplyRecipientsBar', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders a collapsed summary with To, CC, and BCC and expands on Edit', async () => {
    const onExpandedChange = vi.fn();
    const { user, container } = render(
      <ReplyRecipientsBar
        organizationId="org-1"
        to={['alice@example.com']}
        cc={['bob@example.com']}
        bcc={['audit@example.com']}
        onToChange={vi.fn()}
        onCcChange={vi.fn()}
        onBccChange={vi.fn()}
        replyAllAddresses={[]}
        expanded={false}
        onExpandedChange={onExpandedChange}
      />,
    );

    expect(screen.getByText(/alice@example.com/)).toBeInTheDocument();
    expect(screen.getByText(/bob@example.com/)).toBeInTheDocument();
    expect(screen.getByText(/audit@example.com/)).toBeInTheDocument();
    expect(screen.queryByTestId('picker-to')).toBeNull();

    await checkAccessibility(container);

    await user.click(screen.getByRole('button', { name: 'Edit' }));
    expect(onExpandedChange).toHaveBeenCalledWith(true);
  });

  it('adds missing thread participants to CC and expands on Reply all', async () => {
    const onCcChange = vi.fn();
    const onExpandedChange = vi.fn();
    const { user } = render(
      <ReplyRecipientsBar
        organizationId="org-1"
        to={['alice@example.com']}
        cc={['bob@example.com']}
        bcc={[]}
        onToChange={vi.fn()}
        onCcChange={onCcChange}
        onBccChange={vi.fn()}
        replyAllAddresses={['BOB@example.com', 'carol@example.com']}
        expanded={false}
        onExpandedChange={onExpandedChange}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Reply all' }));
    expect(onCcChange).toHaveBeenCalledWith([
      'bob@example.com',
      'carol@example.com',
    ]);
    expect(onExpandedChange).toHaveBeenCalledWith(true);
  });

  it('renders To, CC, and BCC pickers when expanded and collapses on Done', async () => {
    const onToChange = vi.fn();
    const onCcChange = vi.fn();
    const onBccChange = vi.fn();
    const onExpandedChange = vi.fn();
    const { user, container } = render(
      <ReplyRecipientsBar
        organizationId="org-1"
        to={['alice@example.com']}
        cc={[]}
        bcc={[]}
        onToChange={onToChange}
        onCcChange={onCcChange}
        onBccChange={onBccChange}
        replyAllAddresses={[]}
        expanded
        onExpandedChange={onExpandedChange}
      />,
    );

    expect(screen.getByTestId('picker-to')).toBeInTheDocument();
    expect(screen.getByTestId('picker-cc')).toBeInTheDocument();
    expect(screen.getByTestId('picker-bcc')).toBeInTheDocument();
    await checkAccessibility(container);

    await user.click(screen.getByRole('button', { name: 'Add To' }));
    expect(onToChange).toHaveBeenCalledWith([
      'alice@example.com',
      'to-added@example.com',
    ]);

    await user.click(screen.getByRole('button', { name: 'Add CC' }));
    expect(onCcChange).toHaveBeenCalledWith(['cc-added@example.com']);

    await user.click(screen.getByRole('button', { name: 'Add BCC' }));
    expect(onBccChange).toHaveBeenCalledWith(['bcc-added@example.com']);

    await checkAccessibility(container);

    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(onExpandedChange).toHaveBeenCalledWith(false);
  });

  it('shows the visible-recipient warning banner for 2+ To/CC recipients and hides it for BCC-only additions', async () => {
    const onMoveToBcc = vi.fn();
    const view = render(
      <ReplyRecipientsBar
        organizationId="org-1"
        to={['alice@example.com']}
        cc={[]}
        bcc={['b1@example.com', 'b2@example.com']}
        onToChange={vi.fn()}
        onCcChange={vi.fn()}
        onBccChange={vi.fn()}
        onMoveToBcc={onMoveToBcc}
        replyAllAddresses={[]}
        expanded={false}
        onExpandedChange={vi.fn()}
      />,
    );

    expect(
      screen.queryByText(/visible recipients in To\/CC/i),
    ).not.toBeInTheDocument();

    view.rerender(
      <ReplyRecipientsBar
        organizationId="org-1"
        to={['alice@example.com']}
        cc={['carol@example.com']}
        bcc={['b1@example.com', 'b2@example.com']}
        onToChange={vi.fn()}
        onCcChange={vi.fn()}
        onBccChange={vi.fn()}
        onMoveToBcc={onMoveToBcc}
        replyAllAddresses={[]}
        expanded={false}
        onExpandedChange={vi.fn()}
      />,
    );

    expect(screen.getByText('2 visible recipients in To/CC')).toBeVisible();
    await view.user.click(
      screen.getByRole('button', { name: 'Move all to BCC' }),
    );
    expect(onMoveToBcc).toHaveBeenCalledTimes(1);
  });
});
