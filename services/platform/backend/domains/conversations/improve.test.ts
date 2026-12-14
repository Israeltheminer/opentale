import type { Sql } from 'postgres';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { EmptyReplyError } from '../../core/automations_builder/chat_wire';

const mocks = vi.hoisted(() => ({
  resolveDirectModel: vi.fn(),
  runQuery: vi.fn(),
  modelCall: vi.fn(),
  createBuilderModel: vi.fn(),
  openTokenCall: vi.fn(),
  settleTokenCall: vi.fn(async () => 'settled'),
  releaseDirectCall: vi.fn(async () => undefined),
}));

vi.mock('../../core/chat/generate_title', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../core/chat/generate_title')>()),
  resolveDirectModel: mocks.resolveDirectModel,
}));
vi.mock('../../core/automations_builder/model_call', () => ({
  createBuilderModel: (...args: unknown[]) => {
    mocks.createBuilderModel(...args);
    return mocks.modelCall;
  },
}));
vi.mock('../../lib/ctx-shim.ts', () => ({
  createCtxShim: () => ({ runQuery: mocks.runQuery }),
}));
vi.mock('../governance/direct-calls.ts', () => ({
  openTokenCall: mocks.openTokenCall,
  settleTokenCall: mocks.settleTokenCall,
  releaseDirectCall: mocks.releaseDirectCall,
}));

const {
  buildImprovePrompt,
  IMPROVE_MAX_INPUT_CHARS,
  improveConversationMessage,
} = await import('./improve.ts');

// The composer's Improve with AI used to answer, client-side, "Message
// improvement is offline while the platform AI backend is rewritten" — an
// entry a person could enter and submit but never complete (CONV-F8). The
// lane is one bounded direct call; its prompt is what this locks.
describe('buildImprovePrompt', () => {
  it('sends the rules, then the draft, with the instruction ahead of it', () => {
    const messages = buildImprovePrompt({
      originalMessage: 'Hi,\n\nthanks for writing.',
      instruction: 'make it warmer',
    });
    expect(messages).toHaveLength(2);
    expect(messages[0]).toMatchObject({ role: 'system' });
    expect(messages[0]?.content).toContain('Keep every fact');
    expect(messages[1]?.content).toBe(
      'Instruction: make it warmer\n\nDraft:\n\nHi,\n\nthanks for writing.',
    );
  });

  it('omits the instruction line when none was given', () => {
    expect(buildImprovePrompt({ originalMessage: 'x' })[1]?.content).toBe(
      'Draft:\n\nx',
    );
    expect(
      buildImprovePrompt({ originalMessage: 'x', instruction: '   ' })[1]
        ?.content,
    ).toBe('Draft:\n\nx');
  });

  it('bounds the draft it forwards', () => {
    const content = buildImprovePrompt({
      originalMessage: 'y'.repeat(IMPROVE_MAX_INPUT_CHARS + 500),
    })[1]?.content;
    expect(content?.length).toBe('Draft:\n\n'.length + IMPROVE_MAX_INPUT_CHARS);
  });
});

describe('improveConversationMessage and the writer’s limits', () => {
  const SQL = {} as Sql;
  const LEASE = { sessionId: 'direct-call:improve', execId: 'e1' };
  const ARGS = {
    organizationId: 'org-1',
    userId: 'user-1',
    originalMessage: 'Hi, thanks for writing.',
  };

  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.IMPROVE_MODEL_ID;
    delete process.env.IMPROVE_FALLBACK_MODEL_ID;
    mocks.runQuery.mockResolvedValue(null);
    mocks.resolveDirectModel.mockResolvedValue({
      target: { providerSlug: 'openai', modelId: 'gpt-5-mini' },
    });
    mocks.openTokenCall.mockResolvedValue({ allowed: true, lease: LEASE });
    mocks.modelCall.mockResolvedValue({
      content: 'Hello, and thank you for writing.',
      usage: { prompt: 300, completion: 12 },
    });
  });

  it('picks only a model the writer may use, and books the rewrite in its hold’s place [GOV-R8]', async () => {
    await expect(improveConversationMessage(SQL, ARGS)).resolves.toEqual({
      improvedMessage: 'Hello, and thank you for writing.',
    });
    expect(mocks.resolveDirectModel).toHaveBeenCalledWith(
      expect.anything(),
      'org-1',
      null,
      'user-1',
    );
    expect(mocks.openTokenCall).toHaveBeenCalledWith(SQL, {
      organizationId: 'org-1',
      provider: 'openai',
      model: 'gpt-5-mini',
      lane: 'improve',
      subject: { userId: 'user-1', agentSlug: 'inbox-improve' },
      promptTokens: expect.any(Number),
      maxOutputTokens: 1_500,
      maxDurationMs: expect.any(Number),
    });
    expect(mocks.settleTokenCall).toHaveBeenCalledWith(SQL, LEASE, {
      organizationId: 'org-1',
      provider: 'openai',
      model: 'gpt-5-mini',
      inputTokens: 300,
      outputTokens: 12,
    });
  });

  it('tells a writer the model access rules close every model apart from an organization with no provider [GOV-R8]', async () => {
    mocks.resolveDirectModel.mockResolvedValueOnce({ missing: 'model-access' });
    await expect(improveConversationMessage(SQL, ARGS)).rejects.toMatchObject({
      code: 'IMPROVE_NO_MODEL_ACCESS',
      status: 403,
    });
    mocks.resolveDirectModel.mockResolvedValueOnce({ missing: 'provider' });
    await expect(improveConversationMessage(SQL, ARGS)).rejects.toMatchObject({
      code: 'IMPROVE_UNAVAILABLE',
      status: 409,
    });
    expect(mocks.openTokenCall).not.toHaveBeenCalled();
  });

  it('refuses with 429 BUDGET_EXCEEDED before the provider once a limit has no room [GOV-R4]', async () => {
    mocks.openTokenCall.mockResolvedValue({
      allowed: false,
      reason:
        'Usage limit reached. Your monthly cost limit is used up until 2026-11-01T00:00:00.000Z.',
    });
    await expect(improveConversationMessage(SQL, ARGS)).rejects.toMatchObject({
      code: 'BUDGET_EXCEEDED',
      status: 429,
      message: expect.stringContaining('Your monthly cost limit is used up'),
    });
    expect(mocks.modelCall).not.toHaveBeenCalled();
  });

  it('releases the hold of a call that failed without usage, and books an empty reply', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.modelCall.mockRejectedValueOnce(new Error('provider 500'));
    await expect(improveConversationMessage(SQL, ARGS)).rejects.toMatchObject({
      code: 'IMPROVE_FAILED',
    });
    expect(mocks.releaseDirectCall).toHaveBeenCalledWith(SQL, LEASE);
    expect(mocks.settleTokenCall).not.toHaveBeenCalled();

    mocks.modelCall.mockRejectedValueOnce(
      new EmptyReplyError({ prompt: 300, completion: 1_500 }),
    );
    await expect(improveConversationMessage(SQL, ARGS)).rejects.toMatchObject({
      code: 'IMPROVE_FAILED',
    });
    expect(mocks.settleTokenCall).toHaveBeenCalledWith(
      SQL,
      LEASE,
      expect.objectContaining({ inputTokens: 300, outputTokens: 1_500 }),
    );
  });

  it('prefers OpenRouter Gemma free primary when an active OpenRouter credential exists', async () => {
    mocks.runQuery.mockResolvedValueOnce({
      status: 'active',
      authMethod: 'env',
    });

    await expect(improveConversationMessage(SQL, ARGS)).resolves.toEqual({
      improvedMessage: 'Hello, and thank you for writing.',
    });

    expect(mocks.resolveDirectModel).not.toHaveBeenCalled();
    expect(mocks.createBuilderModel).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        target: {
          providerSlug: 'openrouter',
          modelId: 'google/gemma-4-26b-a4b-it:free',
        },
      }),
    );
    expect(mocks.openTokenCall).toHaveBeenCalledWith(
      SQL,
      expect.objectContaining({
        provider: 'openrouter',
        model: 'google/gemma-4-26b-a4b-it:free',
      }),
    );
    expect(mocks.settleTokenCall).toHaveBeenCalledWith(
      SQL,
      LEASE,
      expect.objectContaining({
        provider: 'openrouter',
        model: 'google/gemma-4-26b-a4b-it:free',
        inputTokens: 300,
        outputTokens: 12,
      }),
    );
  });

  it('falls back sequentially from primary OpenRouter model to paid fallback and releases failed lease', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const leasePrimary = { sessionId: 'direct-call:improve', execId: 'e1' };
    const leaseFallback = { sessionId: 'direct-call:improve', execId: 'e2' };
    process.env.IMPROVE_MODEL_ID = 'google/gemma-4-26b-a4b-it:free';
    process.env.IMPROVE_FALLBACK_MODEL_ID = 'google/gemma-4-26b-a4b-it';

    mocks.runQuery.mockResolvedValueOnce({
      status: 'active',
      authMethod: 'api-key',
    });
    mocks.openTokenCall
      .mockResolvedValueOnce({ allowed: true, lease: leasePrimary })
      .mockResolvedValueOnce({ allowed: true, lease: leaseFallback });
    mocks.modelCall
      .mockRejectedValueOnce(new Error('rate limited 429'))
      .mockResolvedValueOnce({
        content: 'Polite fallback rewrite.',
        usage: { prompt: 250, completion: 18 },
      });

    await expect(improveConversationMessage(SQL, ARGS)).resolves.toEqual({
      improvedMessage: 'Polite fallback rewrite.',
    });

    expect(mocks.releaseDirectCall).toHaveBeenCalledWith(SQL, leasePrimary);
    expect(mocks.settleTokenCall).toHaveBeenCalledTimes(1);
    expect(mocks.settleTokenCall).toHaveBeenCalledWith(
      SQL,
      leaseFallback,
      expect.objectContaining({
        provider: 'openrouter',
        model: 'google/gemma-4-26b-a4b-it',
        inputTokens: 250,
        outputTokens: 18,
      }),
    );
  });

  it('uses the chat model after every OpenRouter target fails', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    mocks.runQuery.mockResolvedValueOnce({
      status: 'active',
      authMethod: 'env',
    });
    mocks.modelCall
      .mockRejectedValueOnce(new Error('rate limited 429'))
      .mockRejectedValueOnce(new Error('upstream 503'));

    await expect(improveConversationMessage(SQL, ARGS)).resolves.toEqual({
      improvedMessage: 'Hello, and thank you for writing.',
    });

    expect(mocks.resolveDirectModel).toHaveBeenCalledWith(
      expect.anything(),
      'org-1',
      null,
      'user-1',
    );
    expect(mocks.modelCall).toHaveBeenCalledTimes(3);
    expect(mocks.createBuilderModel).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({
        target: { providerSlug: 'openai', modelId: 'gpt-5-mini' },
      }),
    );
  });

  it('does not call the chat model again when it is an OpenRouter target that already failed', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.runQuery.mockResolvedValueOnce({
      status: 'active',
      authMethod: 'env',
    });
    mocks.resolveDirectModel.mockResolvedValue({
      target: {
        providerSlug: 'openrouter',
        modelId: 'google/gemma-4-26b-a4b-it',
      },
    });
    mocks.modelCall.mockRejectedValue(new Error('rate limited 429'));

    await expect(improveConversationMessage(SQL, ARGS)).rejects.toMatchObject({
      code: 'IMPROVE_FAILED',
      status: 502,
    });
    expect(mocks.modelCall).toHaveBeenCalledTimes(2);
  });

  it('stops immediately on BUDGET_EXCEEDED without calling OpenRouter fallback', async () => {
    mocks.runQuery.mockResolvedValueOnce({
      status: 'active',
      authMethod: 'env',
    });
    mocks.openTokenCall.mockResolvedValueOnce({
      allowed: false,
      reason: 'Budget limit reached',
    });

    await expect(improveConversationMessage(SQL, ARGS)).rejects.toMatchObject({
      code: 'BUDGET_EXCEEDED',
      status: 429,
    });
    expect(mocks.openTokenCall).toHaveBeenCalledTimes(1);
    expect(mocks.modelCall).not.toHaveBeenCalled();
  });
});
