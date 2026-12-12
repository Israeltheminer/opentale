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

  it('renders a collapsed summary with To and CC and expands on Edit', async () => {
    const onExpandedChange = vi.fn();
    const { user, container } = render(
      <ReplyRecipientsBar
        organizationId="org-1"
        to={['alice@example.com']}
        cc={['bob@example.com']}
        onToChange={vi.fn()}
        onCcChange={vi.fn()}
        replyAllAddresses={[]}
        expanded={false}
        onExpandedChange={onExpandedChange}
      />,
    );

    expect(screen.getByText(/alice@example.com/)).toBeInTheDocument();
    expect(screen.getByText(/bob@example.com/)).toBeInTheDocument();
    expect(screen.queryByText(/BCC/i)).not.toBeInTheDocument();
    expect(screen.queryByTestId('picker-to')).toBeNull();

    await checkAccessibility(container);

    await user.click(screen.getByRole('button', { name: 'Edit' }));
    expect(onExpandedChange).toHaveBeenCalledWith(true);
  });

  it('adds missing thread To to To and CC extras to CC on Reply all', async () => {
    const onToChange = vi.fn();
    const onCcChange = vi.fn();
    const onExpandedChange = vi.fn();
    const { user } = render(
      <ReplyRecipientsBar
        organizationId="org-1"
        to={['alice@example.com']}
        cc={['bob@example.com']}
        onToChange={onToChange}
        onCcChange={onCcChange}
        replyAllToAddresses={['extra@example.com']}
        replyAllAddresses={['BOB@example.com', 'carol@example.com']}
        expanded={false}
        onExpandedChange={onExpandedChange}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Reply all' }));
    expect(onToChange).toHaveBeenCalledWith([
      'alice@example.com',
      'extra@example.com',
    ]);
    expect(onCcChange).toHaveBeenCalledWith([
      'bob@example.com',
      'carol@example.com',
    ]);
    expect(onExpandedChange).toHaveBeenCalledWith(true);
  });

  it('renders To and CC pickers when expanded and collapses on Done', async () => {
    const onToChange = vi.fn();
    const onCcChange = vi.fn();
    const onExpandedChange = vi.fn();
    const { user, container } = render(
      <ReplyRecipientsBar
        organizationId="org-1"
        to={['alice@example.com']}
        cc={[]}
        onToChange={onToChange}
        onCcChange={onCcChange}
        replyAllAddresses={[]}
        expanded
        onExpandedChange={onExpandedChange}
      />,
    );

    expect(screen.getByTestId('picker-to')).toBeInTheDocument();
    expect(screen.getByTestId('picker-cc')).toBeInTheDocument();
    expect(screen.queryByTestId('picker-bcc')).toBeNull();
    await checkAccessibility(container);

    await user.click(screen.getByRole('button', { name: 'Add To' }));
    expect(onToChange).toHaveBeenCalledWith([
      'alice@example.com',
      'to-added@example.com',
    ]);

    await user.click(screen.getByRole('button', { name: 'Add CC' }));
    expect(onCcChange).toHaveBeenCalledWith(['cc-added@example.com']);

    await checkAccessibility(container);

    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(onExpandedChange).toHaveBeenCalledWith(false);
  });

  it('shows the visible-recipient warning for first To + Cc, not for extra To alone', () => {
    const view = render(
      <ReplyRecipientsBar
        organizationId="org-1"
        to={['alice@example.com', 'extra@example.com']}
        cc={[]}
        onToChange={vi.fn()}
        onCcChange={vi.fn()}
        replyAllAddresses={[]}
        expanded={false}
        onExpandedChange={vi.fn()}
      />,
    );

    // Extra To becomes Bcc on the wire — only one visible To remains.
    expect(
      screen.queryByText(/visible recipients in To\/CC/i),
    ).not.toBeInTheDocument();

    view.rerender(
      <ReplyRecipientsBar
        organizationId="org-1"
        to={['alice@example.com']}
        cc={['carol@example.com']}
        onToChange={vi.fn()}
        onCcChange={vi.fn()}
        replyAllAddresses={[]}
        expanded={false}
        onExpandedChange={vi.fn()}
      />,
    );

    expect(screen.getByText('2 visible recipients in To/CC')).toBeVisible();
    expect(
      screen.queryByRole('button', { name: 'Move all to BCC' }),
    ).not.toBeInTheDocument();
  });
});
