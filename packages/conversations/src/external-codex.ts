import {
  fileModifiedAt,
  listDirectories,
  listRegularFiles,
  readOptionalTextFile,
} from '@hi-harness/fs';
import path from 'node:path';
import type {
  ChatMessage,
  ChatSnapshot,
  RuntimeKind,
  SidechatSummary,
} from '@hi-harness/contracts';

const EXT_PREFIX = 'ext-codex-';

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

interface CachedEntry {
  summary: SidechatSummary;
  filePath: string;
  mtimeMs: number;
  hasActiveTask: boolean;
  errorCount: number;
  patchedCount: number;
}

export function deriveExternalCodexStatus(
  facts: { mtimeMs: number; hasActiveTask: boolean; errorCount: number; patchedCount: number },
  nowMs = Date.now(),
): NonNullable<SidechatSummary['status']> {
  const ageMs = nowMs - facts.mtimeMs;
  if (facts.hasActiveTask && ageMs < 15 * 60_000) return 'running';
  if (facts.errorCount > 0 && ageMs < 24 * 3600_000) return 'attention';
  if (facts.patchedCount > 0 && ageMs < 24 * 3600_000) return 'review';
  return 'done';
}

export function isExternalCodexId(id: string): boolean {
  return id.startsWith(EXT_PREFIX);
}

export function harnessSourceLabel(kind: RuntimeKind): string {
  switch (kind) {
    case 'codex':
      return 'Codex';
    case 'antigravity':
      return 'Antigravity';
    case 'pi':
      return 'Pi';
    case 'openclaw':
      return 'OpenClaw';
    case 'opencode':
      return 'OpenCode';
    case 'claude-code':
      return 'Claude Code';
    case 'gemini':
      return 'Gemini CLI';
    case 'dsh':
      return 'DeepSeek Harness';
    default:
      return kind;
  }
}

async function readSessionIndex(home: string) {
  const names = new Map<string, string>();
  const index = await readOptionalTextFile(path.join(home, 'session_index.jsonl'));
  for (const line of index?.split('\n') ?? []) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line);
      if (typeof row?.id === 'string' && typeof row.thread_name === 'string')
        names.set(row.id, row.thread_name);
    } catch {
      // The CLI may still be writing the final line.
    }
  }
  return names;
}

async function walkJsonlFiles(dir: string, out: { path: string; mtimeMs: number }[] = []) {
  for (const name of await listDirectories(dir)) await walkJsonlFiles(path.join(dir, name), out);
  for (const name of await listRegularFiles(dir)) {
    if (!name.endsWith('.jsonl')) continue;
    const file = path.join(dir, name);
    const modified = await fileModifiedAt(file);
    if (modified) out.push({ path: file, mtimeMs: modified.getTime() });
  }
  return out;
}

function extractText(content: unknown): string {
  if (!Array.isArray(content)) return typeof content === 'string' ? content : '';
  return content
    .map((c: Record<string, unknown>) => String(c.text || c.output_text || c.input_text || ''))
    .filter(Boolean)
    .join('\n')
    .trim();
}

function cleanPrompt(text: string): string {
  if (!text) return '';
  let s = text
    .replace(/<environment_context>[\s\S]*?<\/environment_context>/g, '')
    .replace(/<INSTRUCTIONS>[\s\S]*?<\/INSTRUCTIONS>/g, '')
    .replace(/<permissions instructions>[\s\S]*?<\/permissions instructions>/g, '')
    .replace(/<collaboration_mode>[\s\S]*?<\/collaboration_mode>/g, '')
    .replace(/<app-context>[\s\S]*?<\/app-context>/g, '')
    .replace(/<turn_aborted>[\s\S]*?<\/turn_aborted>/g, '')
    .trim();
  if (/^# AGENTS\.md\b/i.test(s)) {
    const idx = s.lastIndexOf('</INSTRUCTIONS>');
    if (idx !== -1) s = s.slice(idx + '</INSTRUCTIONS>'.length).trim();
    else return '';
  }
  if (s.startsWith('<') && s.endsWith('>')) return '';
  return s;
}

function extractPatchedFiles(patchText: string): string[] {
  const files = new Set<string>();
  const regex = /^\*\*\* (?:Update|Add|Delete) File: (.+)$/gm;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(patchText)) !== null) files.add(m[1]!.trim());
  return [...files];
}

const fileEntryCache = new Map<string, { mtimeMs: number; entry: CachedEntry }>();

async function scanExternalCodex(home: string): Promise<CachedEntry[]> {
  const indexMap = await readSessionIndex(home);
  const files = (await walkJsonlFiles(path.join(home, 'sessions')))
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, 20);
  const items: CachedEntry[] = [];

  for (const f of files) {
    const cachedFile = fileEntryCache.get(f.path);
    if (cachedFile && cachedFile.mtimeMs === f.mtimeMs) {
      items.push(cachedFile.entry);
      continue;
    }
    const raw = await readOptionalTextFile(f.path);
    if (!raw) continue;
    let meta: Record<string, unknown> | undefined;
    let taskStarted = 0;
    let taskComplete = 0;
    let firstUser = '';
    let lastAsst = '';
    let toolCount = 0;
    let errorCount = 0;
    const patched = new Set<string>();

    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      let obj: { type?: string; payload?: Record<string, unknown> };
      try {
        obj = JSON.parse(line);
      } catch {
        continue;
      }
      const t = obj.type;
      const p = obj.payload ?? {};
      if (t === 'session_meta' && !meta) meta = p;
      else if (t === 'event_msg') {
        if (p.type === 'task_started') taskStarted++;
        else if (p.type === 'task_complete') {
          taskComplete++;
          if (typeof p.last_agent_message === 'string') lastAsst = p.last_agent_message;
        }
      } else if (t === 'response_item') {
        if (p.type === 'message' && p.role === 'user' && !firstUser) {
          const cleaned = cleanPrompt(extractText(p.content));
          if (cleaned && !cleaned.startsWith('You are ') && cleaned.length > 2) {
            firstUser = cleaned.slice(0, 120);
          }
        } else if (p.type === 'message' && p.role === 'assistant') {
          const txt = extractText(p.content);
          if (txt) lastAsst = txt;
        } else if (p.type === 'function_call' || p.type === 'custom_tool_call') {
          toolCount++;
          if (p.name === 'apply_patch' && typeof p.input === 'string') {
            for (const file of extractPatchedFiles(p.input)) patched.add(file);
          }
        } else if (p.type === 'function_call_output' || p.type === 'custom_tool_call_output') {
          const out = typeof p.output === 'string' ? p.output : JSON.stringify(p.output ?? '');
          if (
            /Process exited with code [1-9]|Exit code: [1-9]|"exit_code":[1-9]|Command failed/i.test(
              out,
            )
          ) {
            errorCount++;
          }
        }
      }
    }

    // A dispatched Codex worker also writes a native rollout. Show its managed row only.
    if (meta?.originator === 'hh-sidechat' || meta?.thread_source === 'hh-sidechat') continue;
    const nativeId = String(meta?.id ?? meta?.session_id ?? path.basename(f.path, '.jsonl'));
    const cwd = typeof meta?.cwd === 'string' ? meta.cwd : '';
    const repo = cwd ? path.basename(cwd) : 'local';
    const git = (meta?.git ?? {}) as { branch?: string };
    const branch = typeof git.branch === 'string' ? git.branch : '';
    const originator = typeof meta?.originator === 'string' ? meta.originator : 'codex-cli';
    const sourceLabel = /desktop/i.test(originator) ? 'Codex App' : 'Codex CLI';
    const title =
      indexMap.get(nativeId) ||
      firstUser.split('\n')[0]?.slice(0, 56) ||
      `${sourceLabel} (${repo})`;

    const hasActiveTask = taskStarted > taskComplete;
    const patchedCount = patched.size;

    const summaryLine = lastAsst
      .replace(/[#*`>[\]]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 140);

    const entry: CachedEntry = {
      filePath: f.path,
      mtimeMs: f.mtimeMs,
      hasActiveTask,
      errorCount,
      patchedCount,
      summary: {
        conversationId: `${EXT_PREFIX}${nativeId}`,
        title,
        profileId: 'external-codex',
        folderId: null,
        archived: false,
        createdAt: new Date(f.mtimeMs).toISOString(),
        runtimeKind: 'codex',
        sourceLabel,
        external: true,
        sidechatOrigin: 'external',
        repo,
        ...(branch ? { branch } : {}),
        toolCount,
        patchedFileCount: patchedCount,
        ...(summaryLine ? { summaryLine } : {}),
      },
    };
    fileEntryCache.set(f.path, { mtimeMs: f.mtimeMs, entry });
    items.push(entry);
  }

  return items;
}

// Keep history and in-flight reads local to the Runtime that owns this profile.
export function createExternalCodexReader(home: string, profileId: string) {
  let cache: { at: number; items: CachedEntry[] } | undefined;
  let pending: Promise<CachedEntry[]> | undefined;
  async function entries() {
    if (cache) {
      if (Date.now() - cache.at >= 30_000 && !pending) {
        pending = scanExternalCodex(home)
          .then((items) => {
            cache = { at: Date.now(), items };
            return items;
          })
          .finally(() => {
            pending = undefined;
          });
      }
      return cache.items;
    }
    pending ??= scanExternalCodex(home)
      .then((items) => {
        cache = { at: Date.now(), items };
        return items;
      })
      .finally(() => {
        pending = undefined;
      });
    return pending;
  }
  return {
    async list() {
      const nowMs = Date.now();
      return (await entries()).map((entry) => ({
        ...entry.summary,
        profileId,
        status: deriveExternalCodexStatus(entry, nowMs),
      }));
    },
    async get(conversationId: string) {
      const entry = (await entries()).find(
        (item) => item.summary.conversationId === conversationId,
      );
      if (!entry) return null;
      const raw = await readOptionalTextFile(entry.filePath);
      return raw === null ? null : externalSnapshot(raw, entry, profileId);
    },
  };
}

function externalSnapshot(raw: string, entry: CachedEntry, profileId: string): ChatSnapshot {
  const { conversationId } = entry.summary;
  const messages: ChatMessage[] = [];
  const steps: ExternalCodexStep[] = [];
  const patches: ExternalCodexPatch[] = [];
  const patchedFiles = new Set<string>();
  const stepByCallId = new Map<string, ExternalCodexStep>();
  let turnIndex = 0;
  let model = 'codex';
  let cwd = '';
  let durationMs = 0;
  let errorCount = 0;

  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    let obj: { timestamp?: string; type?: string; payload?: Record<string, unknown> };
    try {
      obj = JSON.parse(line);
    } catch {
      continue;
    }
    const ts = obj.timestamp || entry.summary.createdAt;
    const t = obj.type;
    const p = obj.payload ?? {};

    if (t === 'session_meta' && typeof p.cwd === 'string') cwd = p.cwd;
    else if (t === 'turn_context' && typeof p.model === 'string') model = p.model;
    else if (t === 'event_msg') {
      if (p.type === 'task_started') turnIndex++;
      else if (p.type === 'task_complete') {
        if (typeof p.duration_ms === 'number') durationMs += p.duration_ms;
      }
    } else if (t === 'response_item') {
      if (p.type === 'message' && (p.role === 'user' || p.role === 'assistant')) {
        const rawTxt = extractText(p.content);
        const text = p.role === 'user' ? cleanPrompt(rawTxt) : rawTxt;
        if (!text || (p.role === 'user' && text.startsWith('You are '))) continue;
        messages.push({
          id: `ext-msg-${messages.length + 1}`,
          role: p.role,
          text,
          createdAt: ts,
          origin: p.role === 'user' ? 'human' : 'agent',
        });
      } else if (p.type === 'function_call' || p.type === 'custom_tool_call') {
        const name = String(p.name ?? 'tool');
        const rawInput =
          typeof p.input === 'string'
            ? p.input
            : typeof p.arguments === 'string'
              ? p.arguments
              : JSON.stringify(p.input ?? p.arguments ?? '', null, 2);
        let label = name;
        if (name === 'exec' || name === 'shell_command') {
          try {
            const parsed = JSON.parse(rawInput) as { cmd?: string; command?: string };
            label = parsed.cmd || parsed.command || rawInput.slice(0, 80);
          } catch {
            label = rawInput.split('\n')[0]?.slice(0, 80) || name;
          }
        } else if (name === 'apply_patch') {
          const files = extractPatchedFiles(rawInput);
          for (const f of files) patchedFiles.add(f);
          label = files.length
            ? `apply_patch (${files.map((f) => path.basename(f)).join(', ')})`
            : 'apply_patch';
          patches.push({ turnIndex: Math.max(turnIndex, 1), files, diff: rawInput.slice(0, 8000) });
        }
        const step: ExternalCodexStep = {
          id: String(p.call_id ?? `step-${steps.length + 1}`),
          name,
          label: label.slice(0, 120),
          input: rawInput.slice(0, 3000),
          output: '',
          status: 'ok',
          turnIndex: Math.max(turnIndex, 1),
        };
        steps.push(step);
        if (typeof p.call_id === 'string') stepByCallId.set(p.call_id, step);
      } else if (p.type === 'function_call_output' || p.type === 'custom_tool_call_output') {
        const step = typeof p.call_id === 'string' ? stepByCallId.get(p.call_id) : undefined;
        const out = typeof p.output === 'string' ? p.output : JSON.stringify(p.output ?? '');
        if (step) {
          step.output = out.slice(0, 3000);
          if (
            /Process exited with code [1-9]|Exit code: [1-9]|"exit_code":[1-9]|Command failed/i.test(
              out,
            )
          ) {
            step.status = 'error';
            errorCount++;
          }
        }
      }
    }
  }

  const detail: ExternalCodexDetail = {
    sourceLabel: entry.summary.sourceLabel ?? 'Codex CLI',
    repo: entry.summary.repo ?? 'local',
    branch: entry.summary.branch ?? '',
    cwd,
    model,
    status: entry.summary.status ?? 'done',
    durationMs,
    toolCount: steps.length,
    errorCount,
    patchedFiles: [...patchedFiles],
    steps: steps.slice(-80),
    patches: patches.slice(-12),
  };

  return {
    conversationId,
    purpose: 'history',
    title: entry.summary.title,
    profileId,
    kind: 'codex',
    nativeSessionId: conversationId.slice(EXT_PREFIX.length),
    messages: messages.slice(-60),
    events: [],
    canSend: false,
    status: entry.summary.status === 'running' ? 'running' : 'idle',
    extensions: {
      externalCodex: detail as unknown as import('@hi-harness/contracts').JsonValue,
    },
  };
}
