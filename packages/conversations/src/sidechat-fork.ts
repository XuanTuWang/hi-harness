import {
  ApplicationError,
  type ConversationRunDetail,
  type ForkSidechatInput,
  type MessageView,
  type RequestContext,
} from '@hi-harness/contracts';
import { getRunDetails } from './run-details.js';
import { requireSidechatOwner } from './session-transcript.js';
import type { RuntimeConversationOptions } from './chat-api.js';

type ConfirmedFork = { nativeId: string; messageId: string };

// Native history may contain turns written by another client. Verify the complete
// visible prefix before creating a branch, including replies inherited from ancestors.
export async function verifyForkHistory(
  storage: RuntimeConversationOptions['storage'],
  context: RequestContext,
  end: MessageView,
  nativeTurnIds: readonly string[],
  turnId: (detail: ConversationRunDetail) => string | undefined,
  requireLatest: boolean,
) {
  const mismatch = new ApplicationError(
    'sidechat_history_mismatch',
    'Side chat history differs from native history',
  );
  return storage.transaction(context, async (tx) => {
    const rows = await tx.conversationRows<MessageView>({
      kind: 'messages',
      conversationId: end.conversationId,
      throughSeq: end.seq,
    });
    const expected: string[] = [];
    const localRuns = new Map<string, number>();
    for (const { value } of rows) {
      if (
        value.role !== 'assistant' ||
        value.userInputRequest ||
        (value.displayText === '' && !value.quote)
      )
        continue;
      if (value.syncedTurn) {
        expected.push(value.syncedTurn.id);
        continue;
      }
      const id = value.forkSourceRunId ?? value.originRunId;
      // A local run can emit several assistant messages. Only count it once.
      if (id && !localRuns.has(id)) {
        localRuns.set(id, expected.length);
        expected.push('');
      }
    }
    if (rows.at(-1)?.value.messageId !== end.messageId) throw mismatch;
    const ids = [...localRuns.keys()];
    for (let start = 0; start < ids.length; start += 64) {
      const details = await getRunDetails(tx, ids.slice(start, start + 64));
      for (const { id, value } of details) expected[localRuns.get(id)!] = turnId(value) ?? '';
    }
    const last = expected.at(-1);
    if (!last || expected.some((id, i) => !id || id !== nativeTurnIds[i])) throw mismatch;
    if (requireLatest && nativeTurnIds.length !== expected.length)
      throw new ApplicationError('sidechat_history_updated', 'Side chat changed before copying');
    return last;
  });
}

// Native fork APIs may not accept an idempotency key. Only the caller that
// records the dispatch may send it, including across Runtime restarts.
export async function forkOnce(
  storage: RuntimeConversationOptions['storage'],
  context: RequestContext,
  input: ForkSidechatInput,
  key: string,
  create: (reserve: (end: MessageView) => Promise<void>) => Promise<ConfirmedFork>,
): Promise<ConfirmedFork | { conversationId: string }> {
  const unconfirmed = new ApplicationError(
    'unknown_outcome',
    'Could not confirm the side chat fork',
  );
  const previous = await storage.transaction(context, async (tx) => {
    const saved = await tx.get<string>('conversation-creations', key);
    // A replay skips dispatch, so it must establish ownership independently.
    if (saved) {
      await requireSidechatOwner(tx, context, { conversationId: saved.value });
      return { conversationId: saved.value };
    }
    const intent = await tx.get<Partial<ConfirmedFork>>('sidechat-fork-intents', key);
    if (!intent) return;
    await requireSidechatOwner(tx, context, { conversationId: input.conversationId });
    const { nativeId, messageId = input.messageId } = intent.value;
    if (!nativeId || !messageId) throw unconfirmed;
    return { nativeId, messageId };
  });
  if (previous) return previous;

  let revision: number | undefined;
  try {
    const result = await create(async (end) => {
      // Connect and validate first. A failure before this transaction commits
      // leaves the request free to retry with its original key.
      revision = await storage.transaction(context, async (tx) => {
        if (await tx.get('conversation-creations', key))
          throw new ApplicationError('conflict', 'Side chat fork already saved');
        if (
          input.messageId === undefined &&
          (await tx.lastConversationMessageSeq(input.conversationId)) !== end.seq
        )
          throw new ApplicationError('conflict', 'Side chat changed while preparing the copy');
        const row = await tx.put('sidechat-fork-intents', {
          id: key,
          expectedRevision: null,
          value: { messageId: end.messageId },
        });
        return row.revision;
      });
    });
    if (revision === undefined) throw new ApplicationError('internal', 'Missing fork intent');
    // Save the native ID and original boundary before copying the transcript.
    // A local save failure can then be retried even if the source has grown.
    const expectedRevision = revision;
    await storage.transaction(context, (tx) =>
      tx.put('sidechat-fork-intents', { id: key, expectedRevision, value: result }),
    );
    return result;
  } catch (error) {
    if (revision === undefined) throw error;
    throw unconfirmed;
  }
}
