import { observePreparation } from '@hi-harness/observability';
import {
  modelUsageSourceForTrigger,
  type BackgroundBudgetReminderStage,
  type BackgroundBudgetSnapshot,
  type ContextPack,
  type PromptMemoryRecall,
  type RequestContext,
} from '@hi-harness/contracts';
import type { ConversationContextPort } from '@hi-harness/conversations';
import type { PluginHost } from '@hi-harness/plugin-sdk';
import {
  compileMemoryInjection,
  memoryInjectionTopK,
  type MemoryContextAssessor,
} from '../memory/memory-context.js';
import type { RecalledMemoryTags } from '../memory/recalled-tags.js';
import { createPromptService } from '@hi-harness/prompts';

type ReadBudgetPolicy = (
  context: RequestContext,
) => Promise<
  Pick<
    BackgroundBudgetSnapshot,
    | 'limit'
    | 'remindersEnabled'
    | 'reminderStage'
    | 'cycleEnd'
    | 'timezone'
    | 'remainingTokens'
    | 'usedRatio'
  >
>;

/**
 * Keep recalled memory and the prompt body at the front so new sessions share
 * a stable prompt cache prefix, and place the volatile <current_time> tag
 * after the prompt body, immediately before any trailing feedback block.
 */
function withCurrentTime(
  stable: readonly (string | undefined)[],
  feedback: string | undefined,
  currentTime?: string,
) {
  return [...stable, currentTime, feedback].filter(Boolean).join('\n\n');
}

/** Apply outer-conversation recall after event material has been resolved. */
export interface ResidentMemorySnapshot {
  ids: readonly string[];
  managedBlock: string;
}

function readManagedBlock(profile: string) {
  const begin = '<!-- hh-memory:start -->';
  const end = '<!-- hh-memory:end -->';
  const start = profile.indexOf(begin);
  if (start === -1) return undefined;
  const finish = profile.indexOf(end, start + begin.length);
  if (finish === -1) return undefined;
  return profile.slice(start, finish + end.length);
}

export async function transformConversationPrompt(
  plugins: Pick<PluginHost, 'transformPrompt'>,
  context: RequestContext,
  input: Parameters<ConversationContextPort['compile']>[1],
  pack: ContextPack,
  memory: {
    followup?: { query: string; reminder: string } | undefined;
    local?: PromptMemoryRecall | Promise<PromptMemoryRecall | undefined> | undefined;
    residentMemory?:
      | ResidentMemorySnapshot
      | Promise<ResidentMemorySnapshot | undefined>
      | undefined;
    assessor?: MemoryContextAssessor | undefined;
    recalledTags?: RecalledMemoryTags | undefined;
  } = {},
  readBudgetPolicy?: ReadBudgetPolicy,
  currentTime?: string,
): Promise<ContextPack> {
  const prompts = createPromptService();
  const feedback = await backgroundFeedback(context, input, readBudgetPolicy);
  pack = { ...pack, ...(feedback.stage ? { backgroundBudgetStage: feedback.stage } : {}) };
  const previous = input.messages.filter((message) => message.seq < input.trigger.seq).at(-1);
  const recent = previous ? Array.from(previous.text.trim()).slice(-300).join('') : '';
  const recallQuery = input.eventBatch
    ? input.eventBatch.events
        .map(({ event }) =>
          typeof event.body === 'string' ? event.body : JSON.stringify(event.body),
        )
        .join('\n\n')
    : input.trigger.text;
  const injectMemory = async (pluginRecalls: readonly PromptMemoryRecall[] = []) => {
    const [local, resident] = await Promise.all([memory.local, memory.residentMemory]);
    const userProfile = pack.contextSnapshot?.['USER.md'] ?? '';
    const excludeMemoryIds =
      resident?.ids.length && readManagedBlock(userProfile) === resident.managedBlock
        ? new Set(resident.ids)
        : undefined;
    const dedupedLocal = local
      ? {
          ...local,
          items: (excludeMemoryIds
            ? local.items.filter((item) => !item.memoryId || !excludeMemoryIds.has(item.memoryId))
            : local.items
          ).slice(0, memoryInjectionTopK),
        }
      : undefined;
    const effectiveQuery = memory.followup?.query ?? recallQuery;
    if (memory.recalledTags) {
      memory.recalledTags.setTurnQuery(context, input.conversation.conversationId, effectiveQuery);
    }
    const previousMemory = input.previousMemoryContextWindow ?? input.previousMemoryContext;
    return observePreparation('context.inject_memory', () =>
      compileMemoryInjection(context, {
        query: effectiveQuery,
        now: input.trigger.createdAt,
        recalls: [...(dedupedLocal ? [dedupedLocal] : []), ...pluginRecalls],
        ...(excludeMemoryIds ? { excludeMemoryIds } : {}),
        ...(recent ? { context: recent } : {}),
        ...(previousMemory ? { previous: previousMemory } : {}),
        ...(memory.assessor ? { assessor: memory.assessor } : {}),
        ...(memory.recalledTags
          ? {
              assignTag: (readPath: string) =>
                memory.recalledTags!.register(
                  context,
                  input.conversation.conversationId,
                  readPath,
                  effectiveQuery,
                ),
            }
          : {}),
        useLocalRrfFallback: !!local,
      }),
    );
  };

  const transform = (text: string) =>
    plugins.transformPrompt(context, {
      ...(input.conversation.purpose === 'history'
        ? { id: 'conversation.native-input', version: '1.0.0' }
        : pack.promptRef),
      text,
      owner: pack.owner,
      ...(input.conversation.purpose !== 'goal'
        ? {
            recallInput: {
              messageId: input.trigger.messageId,
              text: recallQuery,
            },
          }
        : {}),
    });
  if (input.conversation.purpose === 'history') {
    const eventPrompt = input.eventBatch
      ? await prompts.render({
          id: 'conversation.events',
          version: '1.3.0',
          variables: { events: JSON.stringify(input.eventBatch) },
        })
      : undefined;
    const native = await transform(
      [
        eventPrompt ? `<system-reminder>\n${eventPrompt.text}\n</system-reminder>` : undefined,
        input.trigger.text,
      ]
        .filter(Boolean)
        .join('\n\n'),
    );
    const injection = await injectMemory(native.memoryRecalls);
    const keepSilentBackgroundWindow = Boolean(
      input.background && !injection.recalledMemories.length,
    );
    const nextWindow = keepSilentBackgroundWindow
      ? input.previousMemoryContextWindow
      : injection.window;
    const nextHashes = keepSilentBackgroundWindow
      ? (input.previousMemoryContextWindow?.entries.map((entry) => entry.hash) ??
        input.previousMemoryContext)
      : injection.hashes;
    return {
      ...pack,
      ...(nextHashes ? { memoryContext: nextHashes, initialMemoryContext: nextHashes } : {}),
      ...(nextWindow ? { memoryContextWindow: nextWindow } : {}),
      ...(injection.recalledMemories.length
        ? {
            recalledMemories: injection.recalledMemories,
            initialRecalledMemories: injection.recalledMemories,
          }
        : {}),
      promptMemoryPrefix: { initial: injection.text.length, continuation: injection.text.length },
      nativeInstruction: withCurrentTime(
        [injection.text, pack.userProfileUpdate, native.text],
        feedback.text,
        currentTime,
      ),
      promptTransforms: native.applied,
    };
  }
  const prompt = await observePreparation('context.transform_instruction', () =>
    transform(pack.instruction),
  );
  // Both paths represent the same frozen input; recall and scoring happen once.
  const continuationText = pack.continuation;
  const [continuation, injection] = await Promise.all([
    continuationText === undefined
      ? undefined
      : observePreparation('context.transform_continuation', () =>
          plugins.transformPrompt(context, {
            ...pack.promptRef,
            text: continuationText,
            owner: pack.owner,
          }),
        ),
    injectMemory(prompt.memoryRecalls),
  ]);
  const keepSilentBackgroundWindow = Boolean(
    input.background && !injection.recalledMemories.length,
  );
  const nextWindow = keepSilentBackgroundWindow
    ? input.previousMemoryContextWindow
    : injection.window;
  const nextHashes = keepSilentBackgroundWindow
    ? (input.previousMemoryContextWindow?.entries.map((entry) => entry.hash) ??
      input.previousMemoryContext)
    : injection.hashes;
  return {
    ...pack,
    ...(nextHashes ? { memoryContext: nextHashes, initialMemoryContext: nextHashes } : {}),
    ...(nextWindow ? { memoryContextWindow: nextWindow } : {}),
    ...(injection.recalledMemories.length ? { recalledMemories: injection.recalledMemories } : {}),
    ...(injection.initialRecalledMemories.length
      ? { initialRecalledMemories: injection.initialRecalledMemories }
      : {}),
    promptMemoryPrefix: {
      initial: injection.initialText.length,
      continuation: injection.text.length,
    },
    instruction: withCurrentTime(
      [injection.initialText, prompt.text, memory.followup?.reminder],
      feedback.text,
      currentTime,
    ),
    ...(continuation
      ? {
          continuation: withCurrentTime(
            [injection.text, continuation.text, memory.followup?.reminder],
            feedback.text,
            currentTime,
          ),
        }
      : {}),
    promptTransforms: prompt.applied,
  };
}

/** Read the policy once per frozen background input. */
async function backgroundFeedback(
  context: RequestContext,
  input: Parameters<ConversationContextPort['compile']>[1],
  readBudgetPolicy?: ReadBudgetPolicy,
): Promise<{ stage?: BackgroundBudgetReminderStage; text?: string }> {
  if (
    !readBudgetPolicy ||
    modelUsageSourceForTrigger(input.inputTrigger ?? input.runTrigger) !== 'background'
  )
    return {};
  const snapshot = await readBudgetPolicy(context);
  if (snapshot.remindersEnabled === false) return {};
  const stage = snapshot.limit === null ? 'abundant' : snapshot.reminderStage;
  if (
    stage === 'abundant' &&
    input.previousBackgroundBudgetStage &&
    input.previousBackgroundBudgetStage !== 'abundant'
  ) {
    const prompt = await createPromptService().render({
      id: 'conversation.background-budget-restored',
      version: '1.1.0',
      variables: {},
    });
    return { stage, text: prompt.text };
  }
  if (
    stage === 'abundant' ||
    (stage === 'restrained' &&
      input.trigger.steering &&
      input.previousBackgroundBudgetStage === stage)
  )
    return { stage };
  const prompt = await createPromptService().render({
    id:
      stage === 'restrained'
        ? 'conversation.background-budget-restrained'
        : 'conversation.background-budget-near-limit',
    version: '1.1.0',
    variables: {
      remaining_tokens:
        snapshot.remainingTokens === null
          ? 'unknown'
          : snapshot.remainingTokens.toLocaleString('en-US'),
      remaining_percent:
        snapshot.usedRatio === null
          ? 'unknown'
          : (Math.max(0, 1 - snapshot.usedRatio) * 100).toFixed(1) + '%',
      reset_at: new Intl.DateTimeFormat('sv-SE', {
        timeZone: snapshot.timezone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23',
      }).format(new Date(snapshot.cycleEnd)),
      timezone: snapshot.timezone,
    },
  });
  return { stage, text: prompt.text };
}
