import '@testing-library/jest-dom/vitest';
import { Button } from '@tale/ui/button';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';

import { cleanup, render, screen, waitFor } from '@/tests/utils/render';

import '@/app/globals.css';

import {
  VisibleRecipientsBanner,
  VisibleRecipientsGuardDialog,
} from './visible-recipients-guard';

function GuardrailHarness({
  onDispatched,
}: {
  onDispatched: (payload: { to: string[]; cc: string[] }) => void;
}) {
  // First To + two Cc = 3 wire-visible; a second To would become Bcc and not count.
  const [to] = useState(['candidate1@example.com']);
  const [cc] = useState(['candidate2@example.com', 'hr-observer@example.com']);
  const [confirmOpen, setConfirmOpen] = useState(false);

  return (
    <div className="max-w-lg space-y-4 p-6">
      <div data-testid="state">{JSON.stringify({ to, cc })}</div>
      <VisibleRecipientsBanner to={to} cc={cc} />
      <Button type="button" onClick={() => setConfirmOpen(true)}>
        Send message
      </Button>
      <VisibleRecipientsGuardDialog
        open={confirmOpen}
        to={to}
        cc={cc}
        onCancel={() => setConfirmOpen(false)}
        onConfirm={() => {
          setConfirmOpen(false);
          onDispatched({ to, cc });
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
  it('warns on 2+ wire-visible recipients, blocks accidental send on Cancel/Escape, and confirms Send anyway', async () => {
    const errors: Error[] = [];
    const onError = (e: ErrorEvent) => {
      errors.push(e.error instanceof Error ? e.error : new Error(e.message));
    };
    window.addEventListener('error', onError);

    const dispatched: Array<{ to: string[]; cc: string[] }> = [];

    try {
      render(
        <GuardrailHarness
          onDispatched={(payload) => dispatched.push(payload)}
        />,
      );

      expect(screen.getByText('3 visible recipients in To/CC')).toBeVisible();
      expect(
        screen.queryByRole('button', { name: 'Move all to BCC' }),
      ).not.toBeInTheDocument();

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
      expect(errors).toEqual([]);
    } finally {
      window.removeEventListener('error', onError);
    }
  });
});
