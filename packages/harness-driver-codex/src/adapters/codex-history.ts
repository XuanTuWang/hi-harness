import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import type { CodexOptions } from './codex.js';
import { questionInputs, type QuestionInput } from './codex-input-history.js';
import type { Rpc } from './rpc.js';

const thread = z.object({
  id: z.string().min(1),
  name: z.string().nullable().optional(),
  preview: z.string().optional(),
  updatedAt: z.number(),
  originator: z.string().nullable().optional(),
  threadSource: z.string().nullable().optional(),
  cwd: z.string().optional(),
  projectId: z.string().nullish(),
  source: z.unknown().optional(),
});
const summary = (item: z.infer<typeof thread>) => ({
  id: item.id,
  title: item.name?.trim() || item.preview?.trim().slice(0, 160) || '未命名 Codex 会话',
  ...(item.cwd ? { cwd: item.cwd } : {}),
  ...(item.projectId ? { projectId: item.projectId } : {}),
  updatedAt: new Date(item.updatedAt * 1000).toISOString(),
  metadata: {
    ...(item.originator !== undefined ? { originator: item.originator } : {}),
    ...(item.threadSource !== undefined ? { threadSource: item.threadSource } : {}),
    ...(item.source !== undefined ? { source: item.source } : {}),
    ...(item.projectId !== undefined ? { projectId: item.projectId } : {}),
  },
});

// Codex holds an exclusive flock for a native writer. Probe the existing inode
// with a nonblocking shared flock and release it when the helper exits.
const writerLockProbe = `
use Fcntl qw(O_RDONLY LOCK_SH LOCK_NB);
use Errno qw(ENOENT EAGAIN EWOULDBLOCK);
sysopen(my $lock, $ARGV[0], O_RDONLY) or exit($! == ENOENT ? 0 : 3);
flock($lock, LOCK_SH | LOCK_NB) and exit 0;
exit(($! == EAGAIN || $! == EWOULDBLOCK) ? 2 : 3);
`;

const turns = z.array(
  z.object({
    id: z.string().optional(),
    status: z.string().optional(),
    itemsView: z.string().optional(),
    startedAt: z.number().nullish(),
    completedAt: z.number().nullish(),
    items: z.array(z.unknown()),
  }),
);

function turnTimestamp(seconds: number | null | undefined) {
  if (seconds == null) return undefined;
  const date = new Date(seconds * 1000);
  return Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
}

const finalReply = z.object({
  text: z.string(),
  // Legacy models omit the phase. Never promote commentary or a partial answer.
  phase: z.literal('final_answer').nullish(),
  delivery: z.null().optional(),
  moderation: z
    .object({
      moderated: z.literal(false),
      display: z.object({ mode: z.literal('show') }).nullish(),
    })
    .nullish(),
});

function sidechatTurn(turn: z.infer<typeof turns>[number], questionInput?: QuestionInput) {
  if (!turn.id) throw new Error('Native history turn identity is unavailable');
  const identity = { id: turn.id, status: turn.status ?? 'unknown' };
  const startedAt = turnTimestamp(turn.startedAt);
  const completedAt = turnTimestamp(turn.completedAt);
  const summary = {
    ...identity,
    ...(startedAt && { startedAt }),
    ...(completedAt && { completedAt }),
    ...(questionInput && { questionInput }),
  };
  // Preserve terminal boundaries without importing partial answers or native diagnostics.
  if (turn.status === 'interrupted' || turn.status === 'failed') return summary;
  if (turn.status !== 'completed' || (turn.itemsView && turn.itemsView !== 'full')) return identity;
  // Preserve the boundary even when this turn cannot be represented as one
  // question and answer. Do not import attachments, tool output or hidden replies.
  let question = false;
  let reply: unknown;
  for (const item of turn.items) {
    if (!item || typeof item !== 'object' || !('type' in item)) return identity;
    if (item.type === 'userMessage') {
      if (question || reply) return identity;
      // Codex does not distinguish the original input from instructions
      // compiled by another client. Never publish the raw user echo.
      question = true;
    } else if (item.type === 'agentMessage') reply = item;
  }
  const answer = finalReply.safeParse(reply);
  if (!question || !answer.success || !answer.data.text.trim()) return identity;
  return { ...summary, assistant: answer.data.text };
}

export function codexHistoryProtocol(
  rpc: Rpc,
  ready: Promise<unknown>,
  options: Pick<CodexOptions, 'cwd' | 'env'>,
  exclude?: (item: z.infer<typeof thread>) => boolean,
  prepared?: (id: string) => boolean,
  readInputs?: (home: string, threadId: string) => Promise<string[]>,
) {
  async function readTurns(id: string, cursor?: string, limit?: number) {
    await ready;
    const result = z
      .object({
        thread: thread.extend({
          model: z.string().nullish(),
          modelProvider: z.string().nullish(),
          turns: turns.optional(),
        }),
      })
      .parse(
        await rpc.request('thread/read', {
          threadId: id,
          includeTurns: limit === undefined && !prepared?.(id),
        }),
      );
    if (result.thread.id !== id) throw new Error('Native history identity mismatch');
    if (exclude?.(result.thread)) throw new Error('Native history is unavailable');
    let items = result.thread.turns ?? [],
      nextCursor: string | undefined;
    if (limit !== undefined && !prepared?.(id)) {
      const page = z.object({ data: turns, nextCursor: z.string().nullish() }).parse(
        await rpc.request('thread/turns/list', {
          threadId: id,
          limit,
          ...(cursor ? { cursor } : {}),
          sortDirection: 'desc',
          itemsView: 'full',
        }),
      );
      items = page.data.reverse();
      nextCursor = page.nextCursor ?? undefined;
    }
    return { source: result.thread, items, nextCursor };
  }
  return {
    async readSidechatTurns(id: string, cursor?: string, afterTurnId?: string) {
      const { items, nextCursor } = await readTurns(id, cursor, 32);
      if (nextCursor && nextCursor === cursor)
        throw new Error('Native history cursor did not advance');
      const home = options.env?.CODEX_HOME;
      const start = items.findIndex((turn) => turn.id === afterTurnId) + 1;
      const questions =
        readInputs && home && afterTurnId && (cursor || start < items.length)
          ? await questionInputs(
              () => readInputs(resolve(options.cwd ?? process.cwd(), home), id),
              id,
              items,
              start,
            )
          : undefined;
      return {
        turns: items.map((turn) =>
          sidechatTurn(turn, turn.id ? questions?.get(turn.id) : undefined),
        ),
        ...(nextCursor && { nextCursor }),
      };
    },
    async list(query: string, cursor?: string, limit = 10) {
      await ready;
      const items: ReturnType<typeof summary>[] = [];
      let next = cursor;
      do {
        const result = z.object({ data: z.array(thread), nextCursor: z.string().nullable() }).parse(
          await rpc.request('thread/list', {
            limit: Math.min(100, limit - items.length),
            sortKey: 'updated_at',
            modelProviders: [],
            sourceKinds: ['cli', 'vscode', 'appServer'],
            useStateDbOnly: true,
            ...(query ? { searchTerm: query } : {}),
            ...(next ? { cursor: next } : {}),
          }),
        );
        for (const item of result.data) if (!exclude?.(item)) items.push(summary(item));
        if (result.nextCursor && result.nextCursor === next)
          throw new Error('Native history cursor did not advance');
        next = result.nextCursor ?? undefined;
      } while (items.length < limit && next);
      return { items, ...(next ? { nextCursor: next } : {}) };
    },
    async isWriteLocked(id: string): Promise<boolean | undefined> {
      if (prepared?.(id)) return false;
      if (process.platform !== 'darwin' && process.platform !== 'linux') return undefined;
      if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) return undefined;
      const env = options.env ?? process.env;
      const lockPath = resolve(
        options.cwd ?? process.cwd(),
        env.CODEX_HOME || join(homedir(), '.codex'),
        'thread-writer-locks',
        id + '.lock',
      );
      return new Promise((done) => {
        execFile(
          '/usr/bin/perl',
          ['-e', writerLockProbe, '--', lockPath],
          { timeout: 1000 },
          (error) => done(error ? (error.code === 2 ? true : undefined) : false),
        );
      });
    },
    async read(id: string, cursor?: string, limit?: number) {
      const { source, items, nextCursor } = await readTurns(id, cursor, limit);
      const messages: {
        id: string;
        role: 'user' | 'assistant';
        text: string;
        nativeRunId?: string;
        createdAt?: string;
      }[] = [];
      let index = 0;
      for (const turn of items)
        for (const value of turn.items) {
          const item = z.object({ type: z.string() }).passthrough().parse(value);
          const messageId =
            typeof item.id === 'string'
              ? item.id
              : (limit === undefined ? id : (turn.id ?? id) + ':' + (cursor ?? '')) + ':' + index++;
          if (item.type === 'userMessage') {
            const user = z
              .object({
                content: z.array(z.object({ type: z.string(), text: z.string().optional() })),
              })
              .parse(item);
            const text = user.content
              .filter((part) => part.type === 'text')
              .map((part) => part.text ?? '')
              .join('\n');
            const createdAt = turnTimestamp(turn.startedAt);
            messages.push({
              id: messageId,
              role: 'user',
              text,
              ...(turn.id ? { nativeRunId: turn.id } : {}),
              ...(createdAt ? { createdAt } : {}),
            });
          } else if (item.type === 'agentMessage') {
            const text = z.object({ text: z.string() }).parse(item).text;
            const createdAt = turnTimestamp(turn.completedAt ?? turn.startedAt);
            messages.push({
              id: messageId,
              role: 'assistant',
              text,
              ...(turn.id ? { nativeRunId: turn.id } : {}),
              ...(createdAt ? { createdAt } : {}),
            });
          }
        }
      const { model, modelProvider } = source;
      return {
        ...summary(source),
        ...(model
          ? { model: { id: model, ...(modelProvider ? { provider: modelProvider } : {}) } }
          : {}),
        messages,
        ...(nextCursor ? { nextCursor } : {}),
      };
    },
  };
}
