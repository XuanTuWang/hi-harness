import { useState } from 'react';
import type { ChatSnapshot, ConversationRunSummary, SidechatSummary } from '@hi-harness/contracts';
import { t } from '../../i18n/locale.js';
import { Icon } from '../../ui/components.js';

export function ManagedSidechatRunSummary({
  events,
  run,
  runId,
  harnessIcon,
  harnessName,
  onOpenTrace,
}: {
  events: ChatSnapshot['events'] | undefined;
  run?: ConversationRunSummary | undefined;
  runId: string;
  harnessIcon?: string | undefined;
  harnessName?: string | undefined;
  onOpenTrace(): void;
}) {
  const steps: { id: string; name: string; input: string; output: string; isError: boolean }[] = [];
  const byCall = new Map<string, (typeof steps)[number]>();

  for (const row of events ?? []) {
    if (row.runId !== runId) continue;
    const ev = row.event;
    if (ev.type === 'tool_started') {
      const step = {
        id: ev.callId || `step-${steps.length + 1}`,
        name: ev.name,
        input: typeof ev.input === 'string' ? ev.input : '',
        output: '',
        isError: false,
      };
      steps.push(step);
      if (ev.callId) byCall.set(ev.callId, step);
    } else if (ev.type === 'tool_completed') {
      const existing = ev.callId ? byCall.get(ev.callId) : undefined;
      const out = typeof ev.output === 'string' ? ev.output : '';
      if (existing) {
        existing.output = out;
        existing.isError = Boolean(ev.failed);
      } else {
        steps.push({
          id: ev.callId || `step-${steps.length + 1}`,
          name: ev.name,
          input: '',
          output: out,
          isError: Boolean(ev.failed),
        });
      }
    }
  }

  const totalSteps = Math.max(run?.toolCalls ?? 0, steps.length);
  const errorCount = Math.max(run?.failedToolCalls ?? 0, steps.filter((s) => s.isError).length);
  const [expanded, setExpanded] = useState(errorCount > 0 && steps.length > 0);
  const startedMs = run?.startedAt ? Date.parse(run.startedAt) : Number.NaN;
  const endedMs = run?.endedAt ? Date.parse(run.endedAt) : Number.NaN;
  const durationSec =
    Number.isFinite(startedMs) && Number.isFinite(endedMs) && endedMs > startedMs
      ? ((endedMs - startedMs) / 1000).toFixed(1)
      : null;

  return (
    <div className="sidechat-t3-worked">
      <button
        type="button"
        className="sidechat-t3-worked-toggle"
        aria-expanded={expanded}
        onClick={() => (steps.length > 0 ? setExpanded((v) => !v) : onOpenTrace())}
      >
        {harnessIcon && (
          <img className="sidechat-t3-worked-icon" src={harnessIcon} alt={harnessName ?? ''} />
        )}
        <span>
          {run?.status === 'succeeded'
            ? t('desktop.task.completed')
            : run?.status === 'failed'
              ? t('desktop.chat.failed')
              : run?.status === 'cancelled'
                ? t('desktop.graph.cancelled')
                : run?.status === 'running'
                  ? t('desktop.chat.running')
                  : t('desktop.sidechats.executionDetails')}
          {durationSec && ` · ${durationSec}s`}
          {totalSteps > 0 && ` · ${t('desktop.sidechats.steps', { count: totalSteps })}`}
          {errorCount > 0 && ` · ${t('desktop.sidechats.errors', { count: errorCount })}`}
        </span>
        <Icon name="chevron" />
      </button>
      {expanded && steps.length > 0 && (
        <div className="sidechat-t3-worked-steps">
          {steps.slice(0, 12).map((step) => (
            <div
              key={step.id}
              className={`sidechat-t3-worked-step${step.isError ? ' is-error' : ''}`}
            >
              <span className="sidechat-t3-worked-step-name">{step.name}</span>
              {step.input && (
                <span className="sidechat-t3-worked-step-arg">
                  {step.input.replace(/\s+/g, ' ').slice(0, 90)}
                </span>
              )}
            </div>
          ))}
          <button type="button" className="sidechat-t3-worked-more" onClick={onOpenTrace}>
            {t('desktop.chat.viewTrace')} ›
          </button>
        </div>
      )}
    </div>
  );
}

export function SidechatDrilldownLinks({
  text,
  sidechats,
  onOpen,
}: {
  text: string;
  sidechats: readonly SidechatSummary[];
  onOpen(conversationId: string): Promise<ChatSnapshot | void>;
}) {
  const [openingId, setOpeningId] = useState<string | null>(null);
  if (!text || !sidechats.length) return null;
  const titleCounts = new Map<string, number>();
  for (const session of sidechats) {
    const title = session.title.trim();
    titleCounts.set(title, (titleCounts.get(title) ?? 0) + 1);
  }
  const matched = sidechats.filter((s) => {
    const title = s.title.trim();
    return (
      text.includes(s.conversationId) ||
      (title.length >= 2 && titleCounts.get(title) === 1 && text.includes(title))
    );
  });
  if (!matched.length) return null;

  return (
    <div className="message-reference-chips">
      {matched.slice(0, 4).map((s) => {
        const harness = s.sourceLabel ?? s.runtimeKind ?? '';
        return (
          <button
            key={s.conversationId}
            type="button"
            className="chat-reference-chip main-sidechat-index-chip"
            disabled={openingId === s.conversationId}
            onClick={async () => {
              setOpeningId(s.conversationId);
              try {
                await onOpen(s.conversationId);
              } finally {
                setOpeningId(null);
              }
            }}
          >
            {s.status === 'running' && (
              <span className="sidechat-status-dot is-running" aria-hidden="true" />
            )}
            <span className="chat-reference-title">{s.title}</span>
            {harness && <span className="chat-reference-source">{harness}</span>}
            {s.autoSettled && (
              <span className="chat-reference-source">{t('desktop.sidechats.settled')}</span>
            )}
            <Icon name="chevron" />
          </button>
        );
      })}
    </div>
  );
}

export interface ExternalCodexStep {
  id: string;
  name: string;
  label: string;
  input: string;
  output: string;
  status: 'ok' | 'error';
  turnIndex: number;
}

export interface ExternalCodexPatch {
  turnIndex: number;
  files: string[];
  diff: string;
}

export interface ExternalCodexDetail {
  sourceLabel: string;
  repo: string;
  branch: string;
  cwd: string;
  model: string;
  status: 'running' | 'attention' | 'review' | 'done';
  durationMs: number;
  toolCount: number;
  errorCount: number;
  patchedFiles: string[];
  steps: ExternalCodexStep[];
  patches: ExternalCodexPatch[];
}

export function readExternalCodexDetail(
  extensions?: Record<string, unknown>,
): ExternalCodexDetail | undefined {
  const raw = extensions?.['externalCodex'];
  if (
    !raw ||
    typeof raw !== 'object' ||
    !('steps' in raw && Array.isArray(raw.steps)) ||
    !('patches' in raw && Array.isArray(raw.patches)) ||
    !('patchedFiles' in raw && Array.isArray(raw.patchedFiles))
  )
    return undefined;
  return raw as ExternalCodexDetail;
}

export function ExternalSessionDetails({ detail }: { detail: ExternalCodexDetail }) {
  const [expanded, setExpanded] = useState(detail.errorCount > 0);
  const [tab, setTab] = useState<'all' | 'error' | 'patch' | 'diff'>(
    detail.errorCount > 0 ? 'error' : 'all',
  );
  const [selectedStepId, setSelectedStepId] = useState<string | null>(null);

  const visibleSteps = detail.steps.filter((s) => {
    if (tab === 'error') return s.status === 'error';
    if (tab === 'patch') return s.name === 'apply_patch';
    return true;
  });

  const dur = detail.durationMs > 0 ? `${(detail.durationMs / 1000).toFixed(1)}s` : '';

  return (
    <section className="sidechat-ext-details" aria-label={t('desktop.sidechats.executionDetails')}>
      <button
        type="button"
        className="sidechat-ext-toggle"
        aria-expanded={expanded}
        onClick={() => setExpanded((prev) => !prev)}
      >
        <span className={`sidechat-status-dot is-${detail.status}`} aria-hidden="true" />
        <span className="sidechat-ext-summary">
          <strong>{detail.sourceLabel}</strong>
          <span>
            · {detail.repo}
            {detail.branch ? ` (${detail.branch})` : ''}
          </span>
          <span>· {t('desktop.sidechats.steps', { count: detail.toolCount })}</span>
          {detail.patchedFiles.length > 0 && (
            <span>
              · {t('desktop.sidechats.changedFiles', { count: detail.patchedFiles.length })}
            </span>
          )}
          {detail.errorCount > 0 && (
            <span className="sidechat-ext-err-count">
              · {t('desktop.sidechats.errors', { count: detail.errorCount })}
            </span>
          )}
          {dur && <span>· {dur}</span>}
        </span>
        <span className="sidechat-ext-chevron">
          {t(expanded ? 'desktop.sidechats.hideDetails' : 'desktop.sidechats.showDetails')}
          <Icon name="chevron" />
        </span>
      </button>

      {expanded && (
        <div className="sidechat-ext-body">
          <div className="sidechat-ext-tabs">
            {(
              [
                ['all', t('desktop.sidechats.allSteps', { count: detail.steps.length })],
                ['error', t('desktop.sidechats.errors', { count: detail.errorCount })],
                [
                  'patch',
                  t('desktop.sidechats.changedFiles', { count: detail.patchedFiles.length }),
                ],
                ['diff', t('desktop.sidechats.diffs', { count: detail.patches.length })],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                aria-pressed={tab === key}
                type="button"
                className={`sidechat-ext-tab${tab === key ? ' is-active' : ''}`}
                onClick={() => {
                  setTab(key);
                  setSelectedStepId(null);
                }}
              >
                {label}
              </button>
            ))}
          </div>

          {tab === 'diff' ? (
            <div className="sidechat-ext-diffs">
              {detail.patches.length === 0 ? (
                <p className="sidechat-ext-empty">{t('desktop.sidechats.noChanges')}</p>
              ) : (
                detail.patches.map((patch, idx) => (
                  <div key={idx} className="sidechat-ext-diff-block">
                    <div className="sidechat-ext-diff-head">
                      {t('desktop.sidechats.turn', { count: patch.turnIndex })} ·{' '}
                      {patch.files.join(', ')}
                    </div>
                    <pre className="sidechat-ext-pre">{patch.diff}</pre>
                  </div>
                ))
              )}
            </div>
          ) : (
            <div className="sidechat-ext-steps">
              {visibleSteps.length === 0 ? (
                <p className="sidechat-ext-empty">{t('desktop.sidechats.noSteps')}</p>
              ) : (
                visibleSteps.slice(-30).map((step) => {
                  const open = selectedStepId === step.id;
                  return (
                    <div
                      key={step.id}
                      className={`sidechat-ext-step${step.status === 'error' ? ' is-error' : ''}`}
                    >
                      <button
                        type="button"
                        className="sidechat-ext-step-row"
                        aria-expanded={open}
                        onClick={() => setSelectedStepId(open ? null : step.id)}
                      >
                        <span className="sidechat-ext-step-turn">T{step.turnIndex}</span>
                        <span className="sidechat-ext-step-name">{step.name}</span>
                        <span className="sidechat-ext-step-label">{step.label}</span>
                        <span className="sidechat-ext-step-more">
                          {t(open ? 'desktop.items.collapse' : 'desktop.sidechats.details')}
                        </span>
                      </button>
                      {open && (
                        <div className="sidechat-ext-step-io">
                          <div className="sidechat-ext-io-label">
                            {t('desktop.developerTools.input')}
                          </div>
                          <pre className="sidechat-ext-pre">
                            {step.input || t('desktop.timeline.noParameters')}
                          </pre>
                          <div className="sidechat-ext-io-label">{t('desktop.timeline.end')}</div>
                          <pre className="sidechat-ext-pre">
                            {step.output || t('desktop.sidechats.noOutput')}
                          </pre>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
