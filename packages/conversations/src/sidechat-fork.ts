import {
  ApplicationError,
  type ConversationRunDetail,
  type ForkSidechatInput,
  type MessageView,
  type RequestContext,
} from '@hi-harness/contracts';
import type { StorageTransaction } from '@hi-harness/storage';
import type { Work } from './conversation-rows.js';
import { getRunDetails } from './run-details.js';
import type { RuntimeConversationOptions } from './chat-api.js';

type ConfirmedFork = { nativeId: string; messageId: string };

// Native runs record the principal, but only the original work also records
// the delegation. A fresh copy inherits that authority from its last reply.
export async function requireSidechatOwner(
  tx: StorageTransaction,
  context: RequestContext,
  target: { conversationId: string } | { runId: string },
) {
  let [work] = await tx.conversationRows<Work>({
    kind: 'work',
    ...('runId' in target ? { runIds: [target.runId] } : target),
    limit: 1,
  });
  if (!work && 'conversationId' in target) {
    const [last] = await tx.conversationRows<MessageView>({
      kind: 'messages',
      conversationId: target.conversationId,
      latest: true,
      limit: 1,
    });
    const runId = last?.value.forkSourceRunId;
    if (runId)
      [work] = await tx.conversationRows<Work>({ kind: 'work', runIds: [runId], limit: 1 });
  }
  const origin = work?.value.origin;
  if (
    !origin ||
    origin.principalId !== context.principalId ||
    origin.delegationRef !== context.delegationRef
  )
    throw new ApplicationError('forbidden', 'Session belongs to a different principal');
}

// Native history may contain turns written by another client. Verify the complete
// visible prefix before creating a branch, including replies inherited from ancestors.
export async function verifyForkHistory(
  storage: RuntimeConversationOptions['storage'],
  context: RequestContext,
  end: MessageView,
  nativeTurnIds: readonly string[],
  whole: boolean,
  turnId: (detail: ConversationRunDetail) => string | undefined,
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
    const runs = new Set<string>();
    for (const { value } of rows) {
      if (
        value.role !== 'assistant' ||
        value.userInputRequest ||
        (value.displayText === '' && !value.quote)
      )
        continue;
      const id = value.forkSourceRunId ?? value.originRunId;
      if (id) runs.add(id);
    }
    const ids = [...runs];
    // A reply fork only needs the selected prefix. A whole copy must also
    // account for any turns appended in another client.
    if (whole && ids.length !== nativeTurnIds.length) throw mismatch;
    const last = nativeTurnIds[ids.length - 1];
    if (
      !last ||
      rows.at(-1)?.value.messageId !== end.messageId ||
      ids.at(-1) !== (end.forkSourceRunId ?? end.originRunId)
    )
      throw mismatch;
    // A run can emit several assistant messages. Compare each run once, in
    // transcript order. Storage does not guarantee the order of a batch read.
    for (let start = 0; start < ids.length; start += 64) {
      const batch = ids.slice(start, start + 64);
      const details = await getRunDetails(tx, batch);
      const turns = new Map(details.map(({ id, value }) => [id, turnId(value)]));
      for (const [i, id] of batch.entries()) {
        const expected = turns.get(id);
        if (!expected || expected !== nativeTurnIds[start + i]) throw mismatch;
      }
    }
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
