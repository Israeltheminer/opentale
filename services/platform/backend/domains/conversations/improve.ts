import type { Sql } from 'postgres';

import { estimateTokens } from '../../../lib/chat/types.ts';
import { EmptyReplyError } from '../../core/automations_builder/chat_wire';
import {
  createBuilderModel,
  type BuilderModelTarget,
} from '../../core/automations_builder/model_call';
import {
  resolveDirectModel,
  type DirectModelTarget,
  type PreferredChatModel,
} from '../../core/chat/generate_title';
import type { ActionCtx } from '../../core/lib/ctx';
import { internal } from '../../core/lib/handler_names';
import { directActiveCredential } from '../../core/lib/providers/direct_credential';
import { logDetail } from '../../db/unavailable.ts';
import { createCtxShim } from '../../lib/ctx-shim.ts';
import { chatShimHandlers } from '../chat/shim.ts';
import {
  openTokenCall,
  releaseDirectCall,
  settleTokenCall,
} from '../governance/direct-calls.ts';
import { ConversationError } from './service.ts';

/**
 * The Inbox composer's "Improve with AI": one bounded direct model call that
 * rewrites the draft, on the same lane the thread-title call runs — the
 * writer's sticky chat model when a direct credential serves it, else the
 * first servable catalog model — booked to the usage ledger under its own
 * agent slug. Nothing is stored: the caller shows the rewrite beside the
 * original and the person accepts or rejects it.
 */

/** The agent slug the rewrite books its tokens under. */
const IMPROVE_AGENT_SLUG = 'inbox-improve';
/** A rewrite outlives no one's patience past this. */
const IMPROVE_TIMEOUT_MS = 20_000;
/** A reply is a few paragraphs; a rewrite is never longer than that. */
const IMPROVE_MAX_OUTPUT_TOKENS = 1_500;
/** Enough draft to rewrite; never a whole document. */
export const IMPROVE_MAX_INPUT_CHARS = 20_000;
export const IMPROVE_MAX_INSTRUCTION_CHARS = 2_000;
/** Editing is mechanical — keep the sampling tight. */
const IMPROVE_TEMPERATURE = 0.3;

const IMPROVE_INSTRUCTIONS = `You improve a reply a support agent is about to send to a customer.

Rewrite the draft below so it reads clearly and professionally.
- Keep every fact, commitment, number, name and link exactly as written; add nothing the draft does not say
- Keep the draft's language, tone and level of formality unless the instruction asks otherwise
- Keep the draft's structure (greeting, paragraphs, sign-off) unless the instruction asks otherwise
- Follow the agent's instruction when one is given
- Return ONLY the improved reply, as Markdown, with no preamble or commentary`;

export interface ImproveMessageArgs {
  organizationId: string;
  userId: string;
  originalMessage: string;
  instruction?: string;
}

/** The two-message prompt: the rule set, then the draft (and instruction). */
export function buildImprovePrompt(args: {
  originalMessage: string;
  instruction?: string;
}): Array<{ role: 'system' | 'user'; content: string }> {
  const instruction = args.instruction?.trim();
  const draft = args.originalMessage.slice(0, IMPROVE_MAX_INPUT_CHARS);
  const user =
    instruction === undefined || instruction.length === 0
      ? `Draft:\n\n${draft}`
      : `Instruction: ${instruction.slice(0, IMPROVE_MAX_INSTRUCTION_CHARS)}\n\nDraft:\n\n${draft}`;
  return [
    { role: 'system', content: IMPROVE_INSTRUCTIONS },
    { role: 'user', content: user },
  ];
}

/** Default OpenRouter model for Inbox Improve (free tier with paid fallback). */
export const DEFAULT_IMPROVE_MODEL_ID = 'google/gemma-4-26b-a4b-it:free';
export const DEFAULT_IMPROVE_FALLBACK_MODEL_ID = 'google/gemma-4-26b-a4b-it';

/** The longest a rewrite may hold its worst case: its own deadline, with
 * room to spare. */
const IMPROVE_CALL_MAX_MS = IMPROVE_TIMEOUT_MS + 60_000;

function improveTargetKey(
  target: Pick<BuilderModelTarget, 'providerSlug' | 'modelId'>,
): string {
  return `${target.providerSlug}/${target.modelId}`;
}

/** Ordered OpenRouter targets for Inbox Improve: free primary + paid fallback. */
export function getOpenRouterImproveTargets(): BuilderModelTarget[] {
  const primaryId =
    process.env.IMPROVE_MODEL_ID?.trim() || DEFAULT_IMPROVE_MODEL_ID;
  const fallbackId =
    process.env.IMPROVE_FALLBACK_MODEL_ID?.trim() ||
    DEFAULT_IMPROVE_FALLBACK_MODEL_ID;
  const targets: BuilderModelTarget[] = [
    { providerSlug: 'openrouter', modelId: primaryId },
  ];
  if (fallbackId !== primaryId) {
    targets.push({ providerSlug: 'openrouter', modelId: fallbackId });
  }
  return targets;
}

async function runImproveAttempt(
  sql: Sql,
  ctx: ActionCtx,
  args: ImproveMessageArgs,
  target: BuilderModelTarget | DirectModelTarget,
  messages: ReturnType<typeof buildImprovePrompt>,
  deadline: AbortController,
): Promise<{ improvedMessage: string }> {
  const call = {
    organizationId: args.organizationId,
    provider: target.providerSlug,
    model: target.modelId,
  };
  const admission = await openTokenCall(sql, {
    ...call,
    lane: 'improve',
    subject: { userId: args.userId, agentSlug: IMPROVE_AGENT_SLUG },
    promptTokens: estimateTokens(
      messages.map((message) => message.content).join('\n'),
    ),
    maxOutputTokens: IMPROVE_MAX_OUTPUT_TOKENS,
    maxDurationMs: IMPROVE_CALL_MAX_MS,
  });
  if (!admission.allowed) {
    throw new ConversationError('BUDGET_EXCEEDED', admission.reason, 429);
  }
  const { lease } = admission;
  const book = async (usage: { prompt: number; completion: number }) => {
    // The call happened whether or not the reply was usable — the org paid
    // for it. Best-effort: a ledger failure must not cost the rewrite.
    await settleTokenCall(sql, lease, {
      ...call,
      inputTokens: usage.prompt,
      outputTokens: usage.completion,
    }).catch((error: unknown) => {
      console.warn(
        '[improveConversationMessage] usage write failed:',
        logDetail(error),
      );
    });
  };
  const release = async () => {
    await releaseDirectCall(sql, lease).catch((error: unknown) => {
      console.warn(
        "[improveConversationMessage] releasing the call's hold failed; it lapses at its deadline:",
        error,
      );
    });
  };

  const model = createBuilderModel(ctx, {
    organizationId: args.organizationId,
    target,
    maxTokens: IMPROVE_MAX_OUTPUT_TOKENS,
    signal: deadline.signal,
  });
  let reply: Awaited<ReturnType<typeof model>>;
  try {
    reply = await model({
      messages,
      temperature: IMPROVE_TEMPERATURE,
      turn: 1,
    });
  } catch (error) {
    if (error instanceof EmptyReplyError && error.usage !== undefined) {
      await book(error.usage);
    } else {
      await release();
    }
    throw error;
  }
  if (reply.usage !== undefined) await book(reply.usage);
  else await release();
  const improved = reply.content.trim();
  if (improved.length === 0) {
    throw new ConversationError(
      'IMPROVE_FAILED',
      'The model answered with an empty rewrite — try again',
      502,
    );
  }
  return { improvedMessage: improved };
}

/**
 * Rewrites the draft. When OpenRouter has an active direct credential, tries
 * the configured Gemma primary model (`IMPROVE_MODEL_ID`) with sequential
 * fallback (`IMPROVE_FALLBACK_MODEL_ID`) before falling back to the
 * organization's sticky chat / first servable model via `resolveDirectModel`.
 */
export async function improveConversationMessage(
  sql: Sql,
  args: ImproveMessageArgs,
): Promise<{ improvedMessage: string }> {
  if (args.originalMessage.trim().length === 0) {
    throw new ConversationError(
      'IMPROVE_EMPTY',
      'There is no draft to improve',
      400,
    );
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the reused title lane; every ctx facility it touches is covered by chatShimHandlers
  const ctx = createCtxShim(chatShimHandlers(sql)) as unknown as ActionCtx;
  const messages = buildImprovePrompt(args);
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), IMPROVE_TIMEOUT_MS);

  const fail = (error?: unknown): never => {
    if (error instanceof ConversationError) throw error;
    console.error('[improveConversationMessage] model call failed:', error);
    throw new ConversationError(
      'IMPROVE_FAILED',
      deadline.signal.aborted
        ? `The rewrite took longer than ${Math.round(IMPROVE_TIMEOUT_MS / 1000)}s — try again`
        : 'The AI provider could not rewrite the message — try again',
      502,
    );
  };

  try {
    const openRouterRow: unknown = await ctx.runQuery(
      internal.provider_credentials.queries.getDefaultCredentialInternal,
      { organizationId: args.organizationId, providerSlug: 'openrouter' },
    );
    const triedTargets = new Set<string>();
    if (directActiveCredential(openRouterRow) !== null) {
      for (const target of getOpenRouterImproveTargets()) {
        if (deadline.signal.aborted) break;
        triedTargets.add(improveTargetKey(target));
        try {
          return await runImproveAttempt(
            sql,
            ctx,
            args,
            target,
            messages,
            deadline,
          );
        } catch (error) {
          if (
            error instanceof ConversationError &&
            error.code === 'BUDGET_EXCEEDED'
          ) {
            throw error;
          }
          console.warn(
            `[improveConversationMessage] target ${target.providerSlug}/${target.modelId} failed:`,
            logDetail(error),
          );
        }
      }
      // The shared deadline already fired. Another model cannot finish in time.
      if (deadline.signal.aborted) return fail();
    }

    const preferred: PreferredChatModel | null = await ctx.runQuery(
      internal.user_preferences.queries.getChatModelInternal,
      { userId: args.userId, organizationId: args.organizationId },
    );
    const picked = await resolveDirectModel(
      ctx,
      args.organizationId,
      preferred,
      args.userId,
    );
    if ('missing' in picked) {
      throw picked.missing === 'model-access'
        ? new ConversationError(
            'IMPROVE_NO_MODEL_ACCESS',
            'None of the models that could rewrite this message is open to you under the organization’s model access rules',
            403,
          )
        : new ConversationError(
            'IMPROVE_UNAVAILABLE',
            'No AI provider can rewrite messages in this organization yet — connect one under Settings › AI providers',
            409,
          );
    }
    // OpenRouter already tried this exact model and it failed.
    if (triedTargets.has(improveTargetKey(picked.target))) return fail();
    try {
      return await runImproveAttempt(
        sql,
        ctx,
        args,
        picked.target,
        messages,
        deadline,
      );
    } catch (error) {
      return fail(error);
    }
  } finally {
    clearTimeout(timer);
  }
}
