import { createHash } from 'node:crypto';
import {
  DecisionProviderError,
  type MemoryContextWindow,
  type MemoryContextWindowEntry,
  type PromptMemoryRecall,
  type RecalledMemorySummary,
  type RequestContext,
} from '@hi-harness/contracts';
import { clipMemoryPreview, findHanPreviewAnchor, type MemoryReranker } from '@hi-harness/memory';

export interface MemoryContextAssessor {
  assess?(
    context: RequestContext,
    input: Parameters<NonNullable<MemoryReranker['assess']>>[1],
    signal: AbortSignal,
  ): Promise<readonly { id: string; confidence?: number; relevant?: boolean }[]>;
}

export const memoryInjectionMinConfidence = 0.7;
export const memoryInjectionTopK = 5;
/** UTF-8 bytes bound byte/subword token counts; reserve includes framing. */
export const memoryInjectionMaxTokens = 18000;
/** Number of subsequent conversation turns a recalled memory stays suppressed. */
export const memoryDeduplicationWindowTurns = 6;
/** Maximum elapsed wall-clock time (ms) a recalled memory stays suppressed. */
export const memoryDeduplicationWindowMs = 30 * 60 * 1000;
const memoryInjectionPreviewBytes = 1024;
const previewStopwords = new Set([
  'what',
  'when',
  'where',
  'which',
  'who',
  'whom',
  'whose',
  'why',
  'how',
  'many',
  'much',
  'did',
  'does',
  'have',
  'has',
  'had',
  'the',
  'and',
  'for',
  'with',
  'from',
  'that',
  'this',
  'about',
  'into',
  'your',
  'you',
  'was',
  'were',
  'are',
  'can',
  'could',
  'would',
  'should',
]);

export function centerExcerpt(
  content: string,
  query: string,
  maxBytes = memoryInjectionPreviewBytes,
) {
  if (Buffer.byteLength(content, 'utf8') <= maxBytes) return content;
  const rawTerms = query.toLowerCase().match(/[a-z0-9]{3,}|[\u4e00-\u9fff]{2,}/g) ?? [];
  const terms = [...new Set(rawTerms.filter((w) => !previewStopwords.has(w)))];
  const lower = content.toLowerCase();
  const hits: number[] = [];
  for (const term of terms) {
    let idx = 0;
    while ((idx = lower.indexOf(term, idx)) !== -1) {
      hits.push(idx);
      idx += term.length;
    }
  }
  let center: number;
  if (hits.length === 0) {
    center = findHanPreviewAnchor(content, query);
  } else {
    hits.sort((a, b) => a - b);
    let bestCount = 0;
    let bestPos = hits[0]!;
    for (let i = 0; i < hits.length; i++) {
      let c = 0;
      for (let j = i; j < hits.length && hits[j]! - hits[i]! <= maxBytes; j++) c++;
      if (c > bestCount) {
        bestCount = c;
        bestPos = hits[Math.floor(i + c / 2)]!;
      }
    }
    center = bestPos;
  }
  return clipMemoryPreview(content, center, maxBytes);
}
/** Optional relevance scoring must leave room for the surrounding conversation preparation. */
const memoryRelevanceTimeoutMs = 5_000;
const withinBudget = (text: string) =>
  Buffer.byteLength(text, 'utf8') + 32 <= memoryInjectionMaxTokens;
const fingerprint = (text: string) =>
  createHash('sha256').update(text.normalize('NFC').replace(/\r\n?/g, '\n').trim()).digest('hex');

type Candidate = PromptMemoryRecall['items'][number] & {
  source: string;
  hash: string;
};

async function assessWithTimeout<T>(assess: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      assess(controller.signal),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          const error = new DecisionProviderError('timeout');
          reject(error);
          controller.abort(error);
        }, memoryRelevanceTimeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

const memoryExcerptMaxChars = 160;
const generatedMemoryPrefix = 'generated:';
const memoryExcerpt = (text: string) => {
  const normalized = text.replace(/\s+/g, ' ').trim();
  const chars = Array.from(normalized);
  return chars.length > memoryExcerptMaxChars
    ? chars.slice(0, memoryExcerptMaxChars).join('') + '…'
    : normalized;
};

function normalizePreviousWindow(
  previous?: readonly string[] | MemoryContextWindow,
): MemoryContextWindow {
  if (!previous) return { turn: 0, entries: [] };
  if (Array.isArray(previous)) {
    const unique = [...new Set(previous)];
    return {
      turn: unique.length ? 1 : 0,
      entries: unique.map((hash) => ({ hash, turn: 1, injectedAt: '' })),
    };
  }
  const window = previous as MemoryContextWindow;
  const turn = Number.isFinite(window.turn) && window.turn >= 0 ? Math.floor(window.turn) : 0;
  const deduped = new Map<string, MemoryContextWindowEntry>();
  for (const entry of window.entries) {
    if (!entry?.hash || !Number.isFinite(entry.turn)) continue;
    const existing = deduped.get(entry.hash);
    if (
      !existing ||
      entry.turn > existing.turn ||
      (entry.turn === existing.turn && entry.injectedAt > existing.injectedAt)
    ) {
      deduped.set(entry.hash, {
        hash: entry.hash,
        turn: Math.floor(entry.turn),
        injectedAt: typeof entry.injectedAt === 'string' ? entry.injectedAt : '',
      });
    }
  }
  return { turn, entries: [...deduped.values()] };
}

function pruneMemoryWindowEntries(
  entries: readonly MemoryContextWindowEntry[],
  currentTurn: number,
  windowTurns: number,
  nowMs: number | undefined,
  windowMs: number,
): MemoryContextWindowEntry[] {
  if (windowTurns <= 0) return [];
  const active: MemoryContextWindowEntry[] = [];
  for (const entry of entries) {
    if (currentTurn - entry.turn > windowTurns) continue;
    if (nowMs !== undefined && entry.injectedAt) {
      const injectedMs = Date.parse(entry.injectedAt);
      if (Number.isFinite(injectedMs) && nowMs - injectedMs > windowMs) continue;
    }
    active.push(entry);
  }
  return active;
}

/** One budget for all recall sources. User text is never parsed or rewritten. */
export async function compileMemoryInjection(
  context: RequestContext,
  input: {
    query: string;
    /** Trigger time; recalled memories are dated relative to its local day. */
    now?: string;
    context?: string;
    recalls: readonly PromptMemoryRecall[];
    /** Memory IDs already resident in USER.md for this turn; excluded before assessment and TopK. */
    excludeMemoryIds?: ReadonlySet<string>;
    previous?: readonly string[] | MemoryContextWindow;
    windowTurns?: number;
    windowMs?: number;
    assessor?: MemoryContextAssessor;
    useLocalRrfFallback?: boolean;
    assignTag?: (readPath: string) => string;
  },
): Promise<{
  text: string;
  hashes: readonly string[];
  window: MemoryContextWindow;
  initialText: string;
  initialHashes: readonly string[];
  recalledMemories: readonly RecalledMemorySummary[];
  initialRecalledMemories: readonly RecalledMemorySummary[];
}> {
  const windowTurns = Math.max(0, input.windowTurns ?? memoryDeduplicationWindowTurns);
  const windowMs = Math.max(0, input.windowMs ?? memoryDeduplicationWindowMs);
  const nowIso = input.now ?? '';
  const nowMs = nowIso ? Date.parse(nowIso) : Number.NaN;
  const hasNowMs = Number.isFinite(nowMs);
  const previousWindow = normalizePreviousWindow(input.previous);
  const currentTurn = previousWindow.turn + 1;
  const activeEntries = pruneMemoryWindowEntries(
    previousWindow.entries,
    currentTurn,
    windowTurns,
    hasNowMs ? nowMs : undefined,
    windowMs,
  );
  const activeHashes = new Set(activeEntries.map((entry) => entry.hash));
  const statuses = input.recalls.map(({ source, partial, reason }) => ({
    source,
    partial,
    reason,
  }));
  const excludedIds = input.excludeMemoryIds;
  const candidates: Candidate[] = input.recalls
    .flatMap((recall) =>
      recall.items.map((item) => ({
        ...item,
        source: recall.source === 'pa' ? 'local' : recall.source,
        readPath:
          recall.source === 'pa' || recall.source === 'local'
            ? item.memoryId
              ? `local/${item.memoryId}`
              : item.readPath
                ? `local/${item.readPath.replace(/^local\//, '')}`
                : undefined
            : item.readPath
              ? `remote/${item.readPath.replace(/^remote\//, '')}`
              : undefined,
        hash: fingerprint(item.content),
      })),
    )
    .filter((item) => item.content.trim() && !(item.memoryId && excludedIds?.has(item.memoryId)));
  // Prefer the strongest already reported signal when two stores return the same full text.
  candidates.sort((a, b) => (b.confidence ?? -1) - (a.confidence ?? -1));
  const unique = new Map<string, Candidate>();
  for (const item of candidates) if (!unique.has(item.hash)) unique.set(item.hash, item);
  const items = [...unique.values()];
  const unscored = items.filter((item) => item.confidence === undefined);
  // Skip LLM assessment when every unscored item is already covered by the active dedup window.
  // When total candidates fit within TopK, already-windowed items cannot displace new slots either.
  const unscoredToAssess =
    items.length <= memoryInjectionTopK
      ? unscored.filter((item) => !activeHashes.has(item.hash))
      : unscored.some((item) => !activeHashes.has(item.hash))
        ? unscored
        : [];
  const relevant = new Set<string>();
  let assessmentUnavailable = false;
  if (unscoredToAssess.length && input.assessor?.assess) {
    try {
      const assess = input.assessor.assess.bind(input.assessor);
      const assessed = await assessWithTimeout((signal) =>
        assess(
          context,
          {
            query: input.query,
            ...(input.context ? { context: input.context } : {}),
            ...(input.now === undefined ? {} : { now: input.now }),
            candidates: unscoredToAssess.map((item, index) => ({
              id: String(index),
              snippets: [
                {
                  memoryId: item.readPath ?? String(index),
                  type: null,
                  ...(item.occurredAt ? { occurredAt: item.occurredAt } : {}),
                  ...(item.title ? { title: item.title } : {}),
                  headingPath: [],
                  content: item.content,
                },
              ],
            })),
          },
          signal,
        ),
      );
      const ids = new Set<string>();
      for (const { id, confidence } of assessed) {
        const item = unscoredToAssess.find((_, index) => String(index) === id);
        if (
          !item ||
          ids.has(id) ||
          (confidence !== undefined &&
            (!Number.isFinite(confidence) || confidence < 0 || confidence > 1))
        )
          throw new Error('invalid_memory_confidence');
        ids.add(id);
      }
      for (const { id, confidence, relevant: judgedRelevant } of assessed) {
        const item = unscoredToAssess[Number(id)]!;
        if (confidence !== undefined) item.confidence = confidence;
        if (judgedRelevant) relevant.add(item.hash);
      }
    } catch (error) {
      assessmentUnavailable = true;
      statuses.push({
        source: 'recall',
        partial: true,
        reason:
          error instanceof DecisionProviderError && error.http_status
            ? `memory_relevance_http_${error.http_status}`
            : 'memory_relevance_unavailable',
      });
    }
  } else if (unscoredToAssess.length) {
    assessmentUnavailable = true;
    statuses.push({ source: 'recall', partial: true, reason: 'memory_relevance_unavailable' });
  }
  const eligible = items
    .filter(
      (item) =>
        relevant.has(item.hash) ||
        (item.confidence !== undefined && item.confidence >= memoryInjectionMinConfidence),
    )
    .sort((a, b) => (b.confidence ?? 1) - (a.confidence ?? 1));
  // Unscored local hits retain the store's RRF order after stable sorting and deduplication.
  // A successful rejection must never be overridden, and remote hits have no local rank.
  const useRrf = input.useLocalRrfFallback && assessmentUnavailable && !eligible.length;
  const ranked = (useRrf ? unscored.filter((item) => item.source === 'local') : eligible).slice(
    0,
    memoryInjectionTopK,
  );
  // Do not backfill remembered slots with progressively weaker candidates on later turns.
  const selected = ranked.filter((item) => !activeHashes.has(item.hash));
  const partial = statuses.filter((status) => status.partial);
  const pathTags = new Map<string, string>();
  let localTagIndex = 1;
  for (const item of selected) {
    if (!item.readPath || pathTags.has(item.readPath)) continue;
    pathTags.set(
      item.readPath,
      input.assignTag ? input.assignTag(item.readPath) : `M${localTagIndex++}`,
    );
  }
  const render = (
    selected: typeof items,
    emitted: string[],
    summaries: RecalledMemorySummary[],
  ) => {
    if (!selected.length && !partial.length) return '';
    const dated = input.now !== undefined && selected.some((item) => item.occurredAt);
    const encode = (items: unknown[]) =>
      `<system-reminder>\n<memory source="recall">\n${JSON.stringify({
        items,
        ...(partial.length ? { partial: true, failures: partial } : {}),
      })
        .replaceAll('<', '\\u003c')
        .replaceAll('>', '\\u003e')}\n</memory>\n</system-reminder>`;
    const compact = selected.map((item) => {
      const tag = item.readPath ? pathTags.get(item.readPath) : undefined;
      return {
        ...(tag ? { tag } : {}),
        source: item.source,
        path: item.readPath,
        confidence: item.confidence,
        ...(useRrf ? { relevance: 'rrf_fallback' } : {}),
        ...(dated && item.occurredAt ? { when: memoryAge(item.occurredAt, input.now!) } : {}),
        content: item.content,
      };
    });
    // Preserve short memories whole; long memories keep a bounded excerpt plus their read reference.
    const packed: typeof compact = [];
    for (const [index, item] of compact.entries()) {
      let content = item.content;
      if (item.path && Buffer.byteLength(content, 'utf8') > memoryInjectionPreviewBytes) {
        content = centerExcerpt(content, input.query, memoryInjectionPreviewBytes);
      }
      if (!withinBudget(encode([...packed, { ...item, content }]))) {
        if (!item.path) continue;
        const chars = Array.from(content);
        let lo = 0,
          hi = chars.length;
        while (lo < hi) {
          const mid = Math.ceil((lo + hi) / 2);
          if (
            withinBudget(
              encode([
                ...packed,
                { ...item, content: chars.slice(0, mid).join('') + '…（全文见路径）' },
              ]),
            )
          )
            lo = mid;
          else hi = mid - 1;
        }
        content = chars.slice(0, lo).join('') + '…（全文见路径）';
      }
      const candidate = { ...item, content };
      if (withinBudget(encode([...packed, candidate]))) {
        packed.push(candidate);
        const raw = selected[index]!;
        emitted.push(raw.hash);
        const wikiId =
          raw.source === 'local' && raw.memoryId?.startsWith(generatedMemoryPrefix)
            ? raw.memoryId.slice(generatedMemoryPrefix.length)
            : undefined;
        summaries.push({
          source: raw.source,
          ...(wikiId ? { memoryId: wikiId } : {}),
          ...(raw.readPath ? { path: raw.readPath } : {}),
          ...(raw.title ? { title: raw.title } : {}),
          ...(raw.occurredAt ? { occurredAt: raw.occurredAt } : {}),
          excerpt: memoryExcerpt(candidate.content),
        });
      }
    }
    const text = encode(packed);
    if (!withinBudget(text)) {
      emitted.length = 0;
      summaries.length = 0;
      return '<system-reminder><memory>{"items":[],"partial":true,"reason":"memory_injection_budget_exceeded"}</memory></system-reminder>';
    }
    return text;
  };
  const emitted: string[] = [];
  const recalledMemories: RecalledMemorySummary[] = [];
  const text = render(selected, emitted, recalledMemories);
  const recordedAt = hasNowMs ? nowIso : '';
  const nextEntries: MemoryContextWindowEntry[] = [
    ...activeEntries,
    ...emitted.map((hash) => ({ hash, turn: currentTurn, injectedAt: recordedAt })),
  ];
  const window: MemoryContextWindow = {
    turn: currentTurn,
    entries: nextEntries,
  };
  const hashes = nextEntries.map((entry) => entry.hash);
  return {
    text,
    hashes,
    window,
    initialText: text,
    initialHashes: hashes,
    recalledMemories,
    initialRecalledMemories: recalledMemories,
  };
}

/** Relative age of a remembered local date, anchored to the trigger's local day. */
function memoryAge(date: string, now: string) {
  const days = Math.round(
    (Date.parse(new Date(now).toLocaleDateString('en-CA')) - Date.parse(date)) / 86_400_000,
  );
  const ago =
    days <= 0
      ? '今天'
      : days === 1
        ? '昨天'
        : days < 7
          ? `${days} 天前`
          : days < 30
            ? `约 ${Math.round(days / 7)} 周前`
            : days < 365
              ? `约 ${Math.round(days / 30)} 个月前`
              : `${Math.floor(days / 365)} 年多前`;
  return `${ago}（${date}）`;
}
