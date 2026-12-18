import { ApplicationError, type MessageView, type RequestContext } from '@hi-harness/contracts';
import type { RuntimeConversationOptions } from './chat-api.js';
import type { Work } from './conversation-rows.js';
import { getRunDetail } from './run-details.js';
import type { SidechatTurnPage } from '@hi-harness/harness-adapter';

// A cancelled request can be the last local message. Its native turn, if
// recorded, also establishes a boundary, even though it has no final reply.
export async function sidechatAnchor(
  storage: RuntimeConversationOptions['storage'],
  context: RequestContext,
  end: MessageView,
): Promise<{ runId: string; nativeId?: string; localStop?: boolean } | undefined> {
  const conversationId = end.conversationId;
  const anchor = (message: MessageView) => {
    const runId = message.syncedTurn?.anchorRunId ?? message.forkSourceRunId ?? message.originRunId;
    if (message.role === 'assistant' && !message.userInputRequest && runId)
      return { runId, ...(message.syncedTurn && { nativeId: message.syncedTurn.id }) };
  };
  const last = anchor(end);
  if (last) return last;
  return storage.transaction(context, async (tx) => {
    let throughSeq = end.seq;
    while (throughSeq > 0) {
      const rows = await tx.conversationRows<MessageView>({
        kind: 'messages',
        conversationId,
        throughSeq,
        latest: true,
        limit: 32,
      });
      if (!rows.length) break;
      const work = await tx.conversationRows<Work>({
        kind: 'work',
        conversationId,
        messageIds: rows.map(({ value }) => value.messageId),
      });
      for (const { value } of rows.sort((a, b) => b.value.seq - a.value.seq)) {
        const known = anchor(value);
        if (known) return known;
        const turn = work.find(({ value: w }) => w.view.messageId === value.messageId)?.value.view;
        if (turn?.runId && (turn.state === 'cancelled' || turn.state === 'failed')) {
          const run = await getRunDetail(tx, turn.runId);
          if (run?.value.events.some((event) => event.nativeRunId))
            return { runId: turn.runId, localStop: true };
        }
        throughSeq = value.seq - 1;
      }
    }
  });
}

export function stoppedTurn(status: string): status is 'interrupted' | 'failed' {
  return status === 'interrupted' || status === 'failed';
}

// The native reader returns the latest page first. Stop at the last verified
// local reply. A missing anchor must never turn into a full transcript import.
export async function sidechatSuffix(
  anchor: string,
  read: (cursor?: string) => Promise<SidechatTurnPage>,
  localStop = false,
) {
  const mismatch = new ApplicationError(
    'sidechat_history_mismatch',
    'Side chat cannot be reconciled',
  );
  const pages: SidechatTurnPage['turns'][] = [];
  const inputs = new Map<string, SidechatTurnPage['turns'][number]>();
  const cursors = new Set<string>();
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await read(cursor);
    const index = page.turns.findIndex((turn) => turn.id === anchor);
    // Check the anchor too. An input can verify at most one turn even
    // when the turns arrive on different pages.
    for (const turn of page.turns) {
      if (!turn.questionInput) continue;
      const { key } = turn.questionInput;
      const previous = inputs.get(key);
      if (previous) {
        delete previous.questionInput;
        delete turn.questionInput;
      } else inputs.set(key, turn);
    }
    const suffix = page.turns.slice(index + 1);
    for (const turn of suffix) {
      if (turn.status === 'inProgress') throw new Error('Native turn is still running');
      if (
        !turn.id ||
        seen.has(turn.id) ||
        turn.id === anchor ||
        (!stoppedTurn(turn.status) && (turn.status !== 'completed' || !turn.assistant?.trim()))
      )
        throw mismatch;
      seen.add(turn.id);
    }
    pages.push(suffix);
    if (index >= 0) {
      // A local stop already has a question but no assistant row. Preserve
      // its native position before later answers, including on nested forks.
      if (localStop) {
        const stopped = page.turns[index]!;
        if (!stoppedTurn(stopped.status)) throw mismatch;
        suffix.unshift(stopped);
      }
      return pages.reverse().flat();
    }
    cursor = page.nextCursor;
    if (!cursor || cursors.has(cursor)) break;
    cursors.add(cursor);
  } while (cursor);
  throw mismatch;
}
