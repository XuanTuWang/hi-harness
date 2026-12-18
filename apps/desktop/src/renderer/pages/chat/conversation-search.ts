import type {
  GoalSummary,
  MemoryRecallItem,
  RecentMessageHit,
  RuntimeKind,
  SidechatSummary,
} from '@hi-harness/contracts';

export type SearchScope = 'all' | 'sidechat' | 'goal' | 'main' | 'external';
export type SearchMatchKind = 'title' | 'keyword' | 'vector';

export interface ConversationSearchResult {
  key: string;
  targetKind: 'main' | 'goal' | 'history';
  conversationId?: string | undefined;
  goalId?: string | undefined;
  title: string;
  snippet?: string | undefined;
  scope: Exclude<SearchScope, 'all'>;
  runtimeKind?: RuntimeKind | undefined;
  tag?: string | undefined;
  updatedAt?: string | undefined;
  matchKinds: SearchMatchKind[];
  score: number;
}

const SYSTEM_BOILERPLATE_RE =
  /^(?:You are hi bot\b|# AGENTS\.md\b|<current_user_profile>|<INSTRUCTIONS>|<permissions instructions>)/i;

export function cleanSearchSnippet(raw: string | undefined, maxLen = 110): string {
  if (!raw) return '';
  let text = raw
    .replace(/<INSTRUCTIONS>[\s\S]*?<\/INSTRUCTIONS>/gi, ' ')
    .replace(/<current_user_profile>[\s\S]*?<\/current_user_profile>/gi, ' ')
    .replace(/<permissions instructions>[\s\S]*?<\/permissions instructions>/gi, ' ')
    .replace(/<collaboration_mode>[\s\S]*?<\/collaboration_mode>/gi, ' ')
    .replace(/<app-context>[\s\S]*?<\/app-context>/gi, ' ')
    .replace(/[#*`>[\]]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text || SYSTEM_BOILERPLATE_RE.test(text)) return '';
  if (text.length > maxLen) text = text.slice(0, maxLen) + '…';
  return text;
}

function tokenizeQuery(query: string): string[] {
  return query
    .trim()
    .toLocaleLowerCase()
    .split(/\s+/)
    .filter((token) => token.length > 0);
}

function scoreLocalText(query: string, tokens: string[], haystack: string): number {
  const lower = haystack.toLocaleLowerCase();
  const trimmed = query.trim().toLocaleLowerCase();
  if (!trimmed) return 1;
  if (lower === trimmed) return 10;
  if (lower.startsWith(trimmed)) return 7;
  if (lower.includes(trimmed)) return 5;
  if (tokens.length > 1 && tokens.every((token) => lower.includes(token))) return 3.5;
  const matched = tokens.filter((token) => lower.includes(token)).length;
  return matched > 0 ? (matched / tokens.length) * 2 : 0;
}

export interface LocalSearchContext {
  agentName: string;
  mainPreview?: string | undefined;
  goals: readonly GoalSummary[];
  sidechats: readonly SidechatSummary[];
  folderNames?: ReadonlyMap<string, string> | undefined;
}

export function buildLocalConversationHits(
  query: string,
  ctx: LocalSearchContext,
): ConversationSearchResult[] {
  const tokens = tokenizeQuery(query);
  const results: ConversationSearchResult[] = [];
  const mainSnippet = cleanSearchSnippet(ctx.mainPreview);

  const mainScore = scoreLocalText(query, tokens, `${ctx.agentName} main ${mainSnippet}`);
  if (!tokens.length || mainScore > 0) {
    results.push({
      key: 'main',
      targetKind: 'main',
      conversationId: 'main',
      title: ctx.agentName,
      snippet: mainSnippet || undefined,
      scope: 'main',
      tag: 'main',
      matchKinds: tokens.length ? ['title'] : [],
      score: tokens.length ? mainScore : 0.8,
    });
  }

  for (const goal of ctx.goals) {
    const score = scoreLocalText(query, tokens, `${goal.title} goal`);
    if (!tokens.length || score > 0) {
      results.push({
        key: `goal:${goal.goalId}`,
        targetKind: 'goal',
        goalId: goal.goalId,
        title: goal.title,
        scope: 'goal',
        tag: goal.state,
        matchKinds: tokens.length ? ['title'] : [],
        score: tokens.length ? score : 0.6,
      });
    }
  }

  for (const session of ctx.sidechats) {
    if (session.archived) continue;
    const projectName =
      session.repo?.trim() ||
      (session.folderId ? ctx.folderNames?.get(session.folderId) : undefined);
    const snippet = cleanSearchSnippet(session.summaryLine);
    const titleScore = scoreLocalText(
      query,
      tokens,
      `${session.title} ${projectName ?? ''} ${session.branch ?? ''} ${session.sourceLabel ?? ''} ${session.runtimeKind ?? ''}`,
    );
    const snippetScore = snippet ? scoreLocalText(query, tokens, snippet) * 0.7 : 0;
    const best = Math.max(titleScore, snippetScore);
    if (!tokens.length || best > 0) {
      results.push({
        key: `history:${session.conversationId}`,
        targetKind: 'history',
        conversationId: session.conversationId,
        title: session.title,
        snippet: snippet || undefined,
        scope: session.external ? 'external' : 'sidechat',
        runtimeKind: session.runtimeKind,
        tag: projectName ?? session.sourceLabel ?? session.runtimeKind,
        updatedAt: session.updatedAt ?? session.createdAt,
        matchKinds: tokens.length ? [titleScore >= snippetScore ? 'title' : 'keyword'] : [],
        score: tokens.length ? best : 0.5,
      });
    }
  }

  return results.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return Date.parse(b.updatedAt ?? '') - Date.parse(a.updatedAt ?? '');
  });
}

function rrf(rank: number, k = 30): number {
  return 1 / (k + rank + 1);
}

export function fuseHybridConversationHits(
  localHits: readonly ConversationSearchResult[],
  recentHits: readonly RecentMessageHit[],
  memoryHits: readonly MemoryRecallItem[],
  ctx: LocalSearchContext,
): ConversationSearchResult[] {
  const sidechatById = new Map(ctx.sidechats.map((s) => [s.conversationId, s]));
  const goalById = new Map(ctx.goals.map((g) => [g.goalId, g]));
  const byKey = new Map<string, ConversationSearchResult>();

  const upsert = (hit: ConversationSearchResult, rankBonus: number) => {
    const existing = byKey.get(hit.key);
    if (!existing) {
      byKey.set(hit.key, { ...hit, score: rankBonus });
      return;
    }
    existing.score += rankBonus;
    for (const mk of hit.matchKinds) {
      if (!existing.matchKinds.includes(mk)) existing.matchKinds.push(mk);
    }
    if (!existing.snippet && hit.snippet) existing.snippet = hit.snippet;
    if (!existing.updatedAt && hit.updatedAt) existing.updatedAt = hit.updatedAt;
  };

  localHits.forEach((hit, idx) => {
    upsert(hit, rrf(idx, 12) * 1.4 + Math.min(hit.score, 10) * 0.01);
  });

  const resolveConversationHit = (
    conversationId: string | undefined,
    snippetRaw: string | undefined,
    matchKind: SearchMatchKind,
    occurredAt?: string,
  ): ConversationSearchResult | undefined => {
    const snippet = cleanSearchSnippet(snippetRaw);
    if (!snippet) return undefined;
    if (!conversationId || conversationId === 'main') {
      return {
        key: 'main',
        targetKind: 'main',
        conversationId: 'main',
        title: ctx.agentName,
        snippet,
        scope: 'main',
        tag: 'main',
        updatedAt: occurredAt,
        matchKinds: [matchKind],
        score: 0,
      };
    }
    const sidechat = sidechatById.get(conversationId);
    if (sidechat) {
      const projectName =
        sidechat.repo?.trim() ||
        (sidechat.folderId ? ctx.folderNames?.get(sidechat.folderId) : undefined);
      return {
        key: `history:${sidechat.conversationId}`,
        targetKind: 'history',
        conversationId: sidechat.conversationId,
        title: sidechat.title,
        snippet,
        scope: sidechat.external ? 'external' : 'sidechat',
        runtimeKind: sidechat.runtimeKind,
        tag: projectName ?? sidechat.sourceLabel ?? sidechat.runtimeKind,
        updatedAt: occurredAt ?? sidechat.updatedAt ?? sidechat.createdAt,
        matchKinds: [matchKind],
        score: 0,
      };
    }
    const goal = goalById.get(conversationId);
    if (goal) {
      return {
        key: `goal:${goal.goalId}`,
        targetKind: 'goal',
        goalId: goal.goalId,
        title: goal.title,
        snippet,
        scope: 'goal',
        tag: goal.state,
        updatedAt: occurredAt,
        matchKinds: [matchKind],
        score: 0,
      };
    }
    return undefined;
  };

  // Recent raw conversation messages (BM25 / keyword recall)
  recentHits.forEach((hit, idx) => {
    const conversationId = hit.conversation.conversationId;
    const resolved = resolveConversationHit(conversationId, hit.text, 'keyword', hit.sentAt);
    if (resolved) upsert(resolved, rrf(idx, 20) * 1.25);
  });

  // Long-term memory hybrid recall (BM25 + Vector cosine)
  memoryHits.forEach((item, idx) => {
    const matchKind: SearchMatchKind = item.matchedBy.includes('vector') ? 'vector' : 'keyword';
    const convId = item.source.conversationId;
    const resolved = resolveConversationHit(
      convId,
      item.content || item.title,
      matchKind,
      item.source.occurredAt ?? item.source.factOccurredAt,
    );
    if (resolved) {
      const weight = matchKind === 'vector' ? 1.15 : 1.0;
      upsert(resolved, rrf(idx, 24) * weight);
    }
  });

  return [...byKey.values()].sort((a, b) => b.score - a.score);
}

export interface NavigationIntentGuard {
  /** Advance the latest navigation intent token (e.g. when selecting any destination). */
  advance(): number;
  /** True only while `token` still matches the most recent navigation intent. */
  isCurrent(token: number): boolean;
  /** Resolve an async lookup and apply its result only if no newer navigation happened. */
  openLatest<T>(load: () => Promise<T>, apply: (value: T) => void): Promise<boolean>;
}

export function createNavigationIntentGuard(): NavigationIntentGuard {
  let seq = 0;
  return {
    advance() {
      seq += 1;
      return seq;
    },
    isCurrent(token: number) {
      return token === seq;
    },
    async openLatest<T>(load: () => Promise<T>, apply: (value: T) => void): Promise<boolean> {
      const token = ++seq;
      const value = await load();
      if (token !== seq) return false;
      apply(value);
      return true;
    },
  };
}
