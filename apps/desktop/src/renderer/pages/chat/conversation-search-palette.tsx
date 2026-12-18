import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import type { createChatClient } from '@hi-harness/client-sdk';
import type {
  GoalSummary,
  MemoryRecallItem,
  RecentMessageHit,
  SidechatSummary,
} from '@hi-harness/contracts';
import { memoryClient } from '../../host/chat-client.js';
import { Icon } from '../../ui/components.js';
import { LoadingSpinner } from '../../ui/loading.js';
import { t } from '../../i18n/locale.js';
import { runtimeIcons } from '../harnesses/harness-settings.js';
import { sidechatDisplayTitle } from './chat-timeline.js';
import {
  buildLocalConversationHits,
  fuseHybridConversationHits,
  type ConversationSearchResult,
  type SearchScope,
} from './conversation-search.js';
import './conversation-search-palette.css';

type Client = ReturnType<typeof createChatClient>;

function formatRelTime(iso: string | undefined): string {
  if (!iso) return '';
  const mins = Math.floor((Date.now() - Date.parse(iso)) / 60_000);
  if (!Number.isFinite(mins) || mins < 1) return t('desktop.sidechats.now');
  if (mins < 60) return t('desktop.sidechats.minutes', { count: mins });
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return t('desktop.sidechats.hours', { count: hrs });
  const days = Math.floor(hrs / 24);
  return t('desktop.sidechats.days', { count: days });
}

interface RemoteHitsState<T> {
  query: string;
  items: T[];
}

export function ConversationSearchPalette({
  open,
  onClose,
  client,
  agentName,
  mainPreview,
  goals,
  onOpenMain,
  onOpenGoal,
  onOpenSidechat,
  onNewSidechat,
}: {
  open: boolean;
  onClose(): void;
  client: Client;
  agentName: string;
  mainPreview?: string | undefined;
  goals: readonly GoalSummary[];
  onOpenMain(): void;
  onOpenGoal(goal: GoalSummary): void;
  onOpenSidechat(conversationId: string): Promise<void> | void;
  onNewSidechat(sources: import('@hi-harness/contracts').SidechatWorkspace['sources']): void;
}) {
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState<SearchScope>('all');
  const [sidechats, setSidechats] = useState<SidechatSummary[]>([]);
  const [sources, setSources] = useState<
    import('@hi-harness/contracts').SidechatWorkspace['sources']
  >([]);
  const [folderNames, setFolderNames] = useState<Map<string, string>>(new Map());
  const [recentState, setRecentState] = useState<RemoteHitsState<RecentMessageHit>>({
    query: '',
    items: [],
  });
  const [memoryState, setMemoryState] = useState<RemoteHitsState<MemoryRecallItem>>({
    query: '',
    items: [],
  });
  const [searching, setSearching] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const searchSeq = useRef(0);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setScope('all');
    setRecentState({ query: '', items: [] });
    setMemoryState({ query: '', items: [] });
    setActiveIndex(0);
    const timer = globalThis.setTimeout(() => inputRef.current?.focus(), 20);
    void client
      .sidechats()
      .then((ws) => {
        setSidechats(ws.sessions);
        setSources(ws.sources);
        setFolderNames(new Map(ws.folders.map((f) => [f.id, f.name])));
      })
      .catch(() => {});
    return () => globalThis.clearTimeout(timer);
  }, [open, client]);

  useEffect(() => {
    if (!open) return;
    const trimmed = query.trim();
    if (!trimmed) {
      setRecentState({ query: '', items: [] });
      setMemoryState({ query: '', items: [] });
      setSearching(false);
      return;
    }
    const seq = ++searchSeq.current;
    setSearching(true);
    const timer = globalThis.setTimeout(() => {
      void Promise.allSettled([
        memoryClient.recallRecentMessages({
          query: trimmed,
          conversations: [
            { sourceKind: 'agent-main', connectionId: 'main', conversationId: 'main' },
          ],
          limit: 20,
        }),
        memoryClient.recall({
          query: trimmed,
          mode: 'hybrid',
          includeGraph: false,
          topK: 15,
        }),
      ]).then(([recentRes, memoryRes]) => {
        if (seq !== searchSeq.current) return;
        const recentFromApi = recentRes.status === 'fulfilled' ? [...recentRes.value.items] : [];
        const recentFromMemory =
          memoryRes.status === 'fulfilled' && memoryRes.value.recent?.state === 'used'
            ? [...memoryRes.value.recent.items]
            : [];
        setRecentState({ query: trimmed, items: [...recentFromApi, ...recentFromMemory] });
        setMemoryState({
          query: trimmed,
          items: memoryRes.status === 'fulfilled' ? [...memoryRes.value.items] : [],
        });
        setSearching(false);
      });
    }, 150);
    return () => globalThis.clearTimeout(timer);
  }, [open, query]);

  const searchCtx = useMemo(
    () => ({ agentName, mainPreview, goals, sidechats, folderNames }),
    [agentName, mainPreview, goals, sidechats, folderNames],
  );

  const trimmedQuery = query.trim();
  const hits = useMemo(() => {
    const local = buildLocalConversationHits(query, searchCtx);
    // Only merge remote BM25 / vector hits when they belong to the current query,
    // preventing stale results from query A from leaking into query B while debouncing.
    const matchedRecent = recentState.query === trimmedQuery ? recentState.items : [];
    const matchedMemory = memoryState.query === trimmedQuery ? memoryState.items : [];
    const merged = trimmedQuery
      ? fuseHybridConversationHits(local, matchedRecent, matchedMemory, searchCtx)
      : local;
    const scoped = scope === 'all' ? merged : merged.filter((item) => item.scope === scope);
    return scoped.slice(0, 20);
  }, [query, trimmedQuery, searchCtx, recentState, memoryState, scope]);

  const quickActions = useMemo(() => {
    if (trimmedQuery.length > 0) return [];
    return [
      {
        id: 'new-sidechat',
        label: t('desktop.sidechats.newChat'),
        shortcut: '⌘N',
        icon: 'plus' as const,
        run: () => {
          onClose();
          onNewSidechat(sources);
        },
      },
      {
        id: 'open-main',
        label: t('desktop.search.openMain', { agentName }),
        shortcut: '⌘1',
        icon: 'chat' as const,
        run: () => {
          onClose();
          onOpenMain();
        },
      },
    ];
  }, [trimmedQuery, agentName, onClose, onNewSidechat, onOpenMain, sources]);

  const totalCount = quickActions.length + hits.length;

  useEffect(() => {
    setActiveIndex(0);
  }, [query, scope]);

  function openHit(hit: ConversationSearchResult) {
    onClose();
    if (hit.targetKind === 'main') {
      onOpenMain();
    } else if (hit.targetKind === 'goal' && hit.goalId) {
      const goal = goals.find((g) => g.goalId === hit.goalId);
      if (goal) onOpenGoal(goal);
    } else if (hit.targetKind === 'history' && hit.conversationId) {
      void onOpenSidechat(hit.conversationId);
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (totalCount > 0) setActiveIndex((i) => (i + 1) % totalCount);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (totalCount > 0) setActiveIndex((i) => (i - 1 + totalCount) % totalCount);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (activeIndex < quickActions.length) {
        quickActions[activeIndex]?.run();
      } else {
        const hit = hits[activeIndex - quickActions.length];
        if (hit) openHit(hit);
      }
    }
  }

  if (!open) return null;

  const scopes: { id: SearchScope; label: string }[] = [
    { id: 'all', label: t('desktop.search.scopeAll') },
    { id: 'sidechat', label: t('desktop.search.scopeSidechat') },
    { id: 'goal', label: t('desktop.search.scopeGoal') },
    { id: 'main', label: t('desktop.search.scopeMain') },
    { id: 'external', label: t('desktop.sidechats.externalCli') },
  ];

  return createPortal(
    <div
      className="conv-search-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="conv-search-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={t('desktop.sidechats.search')}
        onKeyDown={handleKeyDown}
      >
        <div className="conv-search-header">
          <Icon name="search" />
          <input
            ref={inputRef}
            type="search"
            className="conv-search-input"
            value={query}
            placeholder={t('desktop.search.placeholder', { agentName })}
            onChange={(event) => setQuery(event.target.value)}
          />
          {searching ? (
            <LoadingSpinner />
          ) : query ? (
            <button
              type="button"
              className="icon-button conv-search-clear"
              aria-label={t('desktop.search.clear')}
              onClick={() => setQuery('')}
            >
              <Icon name="close" />
            </button>
          ) : (
            <kbd className="conv-search-kbd">Esc</kbd>
          )}
        </div>

        <div className="conv-search-body" role="listbox">
          {quickActions.length > 0 && (
            <div className="conv-search-group">
              <div className="conv-search-group-label">{t('desktop.search.quickActions')}</div>
              {quickActions.map((action, idx) => (
                <button
                  key={action.id}
                  type="button"
                  role="option"
                  aria-selected={activeIndex === idx}
                  className={`conv-search-row${activeIndex === idx ? ' is-active' : ''}`}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={action.run}
                >
                  <span className="conv-search-row-icon">
                    <Icon name={action.icon} />
                  </span>
                  <span className="conv-search-row-main">
                    <span className="conv-search-row-title">{action.label}</span>
                  </span>
                  <kbd className="conv-search-kbd">{action.shortcut}</kbd>
                </button>
              ))}
            </div>
          )}

          <div className="conv-search-group">
            <div className="conv-search-group-label">
              {trimmedQuery
                ? t('desktop.search.matchingChats', { count: hits.length })
                : t('desktop.search.recentChats')}
            </div>
            {hits.length === 0 ? (
              <div className="conv-search-empty">
                {searching ? t('desktop.search.searching') : t('desktop.search.empty')}
              </div>
            ) : (
              hits.map((hit, idx) => {
                const rowIndex = quickActions.length + idx;
                const runtimeIcon =
                  hit.runtimeKind && Object.hasOwn(runtimeIcons, hit.runtimeKind)
                    ? runtimeIcons[hit.runtimeKind as keyof typeof runtimeIcons]
                    : undefined;
                const isSemantic = hit.matchKinds.includes('vector');
                const isKeyword = hit.matchKinds.includes('keyword');
                return (
                  <button
                    key={hit.key}
                    type="button"
                    role="option"
                    aria-selected={activeIndex === rowIndex}
                    className={`conv-search-row${activeIndex === rowIndex ? ' is-active' : ''}`}
                    onMouseEnter={() => setActiveIndex(rowIndex)}
                    onClick={() => openHit(hit)}
                  >
                    <span className="conv-search-row-icon">
                      {runtimeIcon ? (
                        <img src={runtimeIcon} alt="" className="conv-search-runtime-icon" />
                      ) : (
                        <Icon
                          name={
                            hit.scope === 'goal'
                              ? 'goals'
                              : hit.scope === 'main'
                                ? 'chat'
                                : 'sidechats'
                          }
                        />
                      )}
                    </span>
                    <span className="conv-search-row-main">
                      <span className="conv-search-row-title">
                        {hit.targetKind === 'history' ? sidechatDisplayTitle(hit.title) : hit.title}
                      </span>
                      {hit.snippet && (
                        <span className="conv-search-row-snippet">{hit.snippet}</span>
                      )}
                    </span>
                    <span className="conv-search-row-meta">
                      {trimmedQuery && (isSemantic || isKeyword) && (
                        <span
                          className={`conv-search-match-tag${isSemantic ? ' is-semantic' : ''}`}
                        >
                          {isSemantic ? t('desktop.search.semantic') : 'BM25'}
                        </span>
                      )}
                      {hit.tag && <span className="conv-search-tag">{hit.tag}</span>}
                      {hit.updatedAt && (
                        <span className="conv-search-time">{formatRelTime(hit.updatedAt)}</span>
                      )}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>

        <div className="conv-search-footer">
          <div className="conv-search-scopes" role="tablist">
            {scopes.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={scope === item.id}
                className={`conv-search-scope-pill${scope === item.id ? ' is-selected' : ''}`}
                onClick={() => setScope(item.id)}
              >
                {item.label}
              </button>
            ))}
          </div>
          <div className="conv-search-hints">
            <span>
              <kbd>↑</kbd> <kbd>↓</kbd>
            </span>
            <span>
              <kbd>↵</kbd> {t('desktop.search.open')}
            </span>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
