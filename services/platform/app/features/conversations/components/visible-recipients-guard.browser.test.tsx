import '@testing-library/jest-dom/vitest';
import { Button } from '@tale/ui/button';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';

import { cleanup, render, screen, waitFor } from '@/tests/utils/render';

import '@/app/globals.css';

import {
  moveVisibleToBcc,
  VisibleRecipientsBanner,
  VisibleRecipientsGuardDialog,
} from './visible-recipients-guard';

function GuardrailHarness({
  onDispatched,
}: {
  onDispatched: (payload: {
    to: string[];
    cc: string[];
    bcc: string[];
  }) => void;
}) {
  const [to, setTo] = useState([
    'candidate1@example.com',
    'candidate2@example.com',
  ]);
  const [cc, setCc] = useState(['hr-observer@example.com']);
  const [bcc, setBcc] = useState<string[]>([]);
  const [confirmOpen, setConfirmOpen] = useState(false);

  const handleMoveToBcc = () => {
    const next = moveVisibleToBcc({
      to,
      cc,
      bcc,
      selfAddress: 'jobs@activ.ng',
    });
    setTo(next.to);
    setCc(next.cc);
    setBcc(next.bcc);
  };

  return (
    <div className="max-w-lg space-y-4 p-6">
      <div data-testid="state">{JSON.stringify({ to, cc, bcc })}</div>
      <VisibleRecipientsBanner to={to} cc={cc} onMoveToBcc={handleMoveToBcc} />
      <Button type="button" onClick={() => setConfirmOpen(true)}>
        Send message
      </Button>
      <VisibleRecipientsGuardDialog
        open={confirmOpen}
        to={to}
        cc={cc}
        bcc={bcc}
        onCancel={() => setConfirmOpen(false)}
        onMoveToBcc={() => {
          handleMoveToBcc();
          setConfirmOpen(false);
        }}
        onConfirm={() => {
          setConfirmOpen(false);
          onDispatched({ to, cc, bcc });
        }}
      />
    </div>
  );
}

beforeEach(async () => {
  await page.viewport(1024, 768);
});

afterEach(cleanup);

describe('Visible recipients guardrail (real browser)', () => {
  it('warns on 2+ visible recipients, blocks accidental send on Cancel/Escape, moves to BCC, and confirms Send anyway cleanly', async () => {
    const errors: Error[] = [];
    const onError = (e: ErrorEvent) => {
      errors.push(e.error instanceof Error ? e.error : new Error(e.message));
    };
    window.addEventListener('error', onError);

    const dispatched: Array<{ to: string[]; cc: string[]; bcc: string[] }> = [];

    try {
      render(
        <GuardrailHarness
          onDispatched={(payload) => dispatched.push(payload)}
        />,
      );

      expect(screen.getByText('3 visible recipients in To/CC')).toBeVisible();

      await userEvent.click(
        screen.getByRole('button', { name: 'Send message' }),
      );
      await waitFor(() => {
        expect(
          screen.getByRole('dialog', {
            name: /Send to 3 visible recipients/i,
          }),
        ).toBeVisible();
      });

      await userEvent.keyboard('{Escape}');
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      });
      expect(dispatched).toEqual([]);

      await userEvent.click(
        screen.getByRole('button', { name: 'Send message' }),
      );
      const sendAnyway = await screen.findByRole('button', {
        name: 'Send anyway',
      });
      await userEvent.click(sendAnyway);
      expect(dispatched).toHaveLength(1);

      await userEvent.click(
        screen.getByRole('button', { name: 'Move all to BCC' }),
      );
      await waitFor(() => {
        expect(
          screen.queryByText(/visible recipients in To\/CC/i),
        ).not.toBeInTheDocument();
      });
      expect(screen.getByTestId('state')).toHaveTextContent(
        JSON.stringify({
          to: ['jobs@activ.ng'],
          cc: [],
          bcc: [
            'candidate1@example.com',
            'candidate2@example.com',
            'hr-observer@example.com',
          ],
        }),
      );
      expect(errors).toEqual([]);
    } finally {
      window.removeEventListener('error', onError);
    }
  });
});
