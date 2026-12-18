import { useEffect, useMemo, useRef, useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import type { SidechatCommand, SidechatFolder } from '@hi-harness/contracts';
import { t, useDesktopLanguage } from '../../i18n/locale.js';
import { Icon } from '../../ui/components.js';

export type ProjectSourceKind = 'new' | 'local' | 'git' | 'github';

export interface ProjectMeta {
  sourceKind: ProjectSourceKind;
  path?: string;
  gitUrl?: string;
}

const PROJECT_META_KEY = 'hh.sidechat.projectMeta.v1';

export function readProjectMeta(): Record<string, ProjectMeta> {
  try {
    const raw = globalThis.localStorage?.getItem(PROJECT_META_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, ProjectMeta>) : {};
  } catch {
    return {};
  }
}

export function writeProjectMeta(id: string, meta: ProjectMeta) {
  try {
    const next = { ...readProjectMeta(), [id]: meta };
    globalThis.localStorage?.setItem(PROJECT_META_KEY, JSON.stringify(next));
  } catch {
    // ignore storage errors
  }
}

export function projectMonogram(name: string): string {
  const cleaned = name.trim();
  if (!cleaned) return 'PR';
  const parts = cleaned.split(/[-_/\s]+/).filter(Boolean);
  if (parts.length >= 2) {
    return (parts[0]![0]! + parts[1]![0]!).toUpperCase();
  }
  return cleaned.slice(0, 2).toUpperCase();
}

const TONES = ['purple', 'blue', 'emerald', 'amber', 'rose'] as const;
export type ProjectTone = (typeof TONES)[number];

export function projectTone(name: string): ProjectTone {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) | 0;
  }
  return TONES[Math.abs(hash) % TONES.length]!;
}

export interface ProjectListItem {
  id: string;
  name: string;
  folder?: SidechatFolder | undefined;
  virtualRepo?: boolean | undefined;
  meta?: ProjectMeta | undefined;
  urgentStatus?: 'attention' | 'running' | 'review' | undefined;
  activeCount: number;
}

function deriveProjectName(sourceKind: ProjectSourceKind, value: string): string {
  const trimmed = value.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (sourceKind === 'git' || sourceKind === 'github') {
    const last = trimmed.split(/[/:]/).filter(Boolean).pop() ?? trimmed;
    return last.replace(/\.git$/i, '');
  }
  if (sourceKind === 'local') {
    return trimmed.split('/').filter(Boolean).pop() ?? trimmed;
  }
  return trimmed;
}

export function ProjectSwitcherPopover({
  open,
  onOpenChange,
  disabled,
  projects,
  selectedProjectId,
  onSelectProject,
  onManageFolder,
  manage,
  onCreatedProject,
  archivedCount = 0,
  showArchived = false,
  onToggleArchived,
}: {
  open: boolean;
  onOpenChange(open: boolean): void;
  disabled?: boolean;
  projects: ProjectListItem[];
  selectedProjectId: string | null;
  onSelectProject(id: string | null): void;
  onManageFolder(folder: SidechatFolder, anchor: HTMLButtonElement): void;
  manage(command: SidechatCommand): Promise<void>;
  onCreatedProject(id: string): void;
  archivedCount?: number;
  showArchived?: boolean;
  onToggleArchived?(): void;
}) {
  useDesktopLanguage();
  const [view, setView] = useState<'list' | 'sources' | 'create'>('list');
  const [sourceKind, setSourceKind] = useState<ProjectSourceKind>('new');
  const [search, setSearch] = useState('');
  const [inputValue, setInputValue] = useState('');
  const [customName, setCustomName] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) {
      setView('list');
      setSearch('');
      setInputValue('');
      setCustomName('');
      setError('');
      setActiveIndex(0);
      return;
    }
    const timer = globalThis.setTimeout(() => searchRef.current?.focus(), 20);
    return () => globalThis.clearTimeout(timer);
  }, [open, view]);

  const needle = search.trim().toLowerCase();
  const filteredProjects = useMemo(
    () =>
      needle
        ? projects.filter(
            (project) =>
              project.name.toLowerCase().includes(needle) ||
              project.meta?.path?.toLowerCase().includes(needle),
          )
        : projects,
    [needle, projects],
  );

  const sources: {
    kind: ProjectSourceKind;
    title: string;
    description: string;
    placeholder: string;
  }[] = [
    {
      kind: 'new',
      title: t('desktop.sidechats.projectSourceNew'),
      description: t('desktop.sidechats.projectSourceNewDesc'),
      placeholder: t('desktop.sidechats.projectNamePlaceholder'),
    },
    {
      kind: 'local',
      title: t('desktop.sidechats.projectSourceLocal'),
      description: t('desktop.sidechats.projectSourceLocalDesc'),
      placeholder: '/Users/you/workspace/my-project',
    },
    {
      kind: 'git',
      title: t('desktop.sidechats.projectSourceGit'),
      description: t('desktop.sidechats.projectSourceGitDesc'),
      placeholder: 'https://github.com/org/repo.git',
    },
    {
      kind: 'github',
      title: t('desktop.sidechats.projectSourceGithub'),
      description: t('desktop.sidechats.projectSourceGithubDesc'),
      placeholder: 'owner/repo',
    },
  ];

  const filteredSources = needle
    ? sources.filter(
        (source) =>
          source.title.toLowerCase().includes(needle) ||
          source.description.toLowerCase().includes(needle),
      )
    : sources;

  function handleListKey(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing) return;
    const fromSearch = event.target === searchRef.current;
    const buttons = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>('.project-switcher-item'),
    );
    const firstMatch = buttons.find((button) => button.closest('.project-switcher-row'));
    if (event.key === 'Enter' && fromSearch) {
      event.preventDefault();
      firstMatch?.click();
      return;
    }
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    const down = event.key === 'ArrowDown';
    if (fromSearch) {
      const target = down ? (firstMatch ?? buttons[0]) : buttons.at(-1);
      target?.focus();
      return;
    }
    const index = buttons.findIndex((button) => button === event.target);
    (buttons[index + (down ? 1 : -1)] ?? searchRef.current)?.focus();
  }

  async function submitCreate(event: React.FormEvent) {
    event.preventDefault();
    const derived = customName.trim() || deriveProjectName(sourceKind, inputValue);
    if (!derived) {
      setError(t('desktop.sidechats.projectNameRequired'));
      return;
    }
    setSaving(true);
    setError('');
    const folderId = crypto.randomUUID();
    try {
      await manage({ action: 'folder-create', folderId, name: derived });
      writeProjectMeta(folderId, {
        sourceKind,
        ...(sourceKind === 'local' && inputValue.trim() ? { path: inputValue.trim() } : {}),
        ...((sourceKind === 'git' || sourceKind === 'github') && inputValue.trim()
          ? { gitUrl: inputValue.trim() }
          : {}),
      });
      onCreatedProject(folderId);
      onOpenChange(false);
    } catch {
      setError(t('desktop.sidechats.projectCreateFailed'));
    } finally {
      setSaving(false);
    }
  }

  const currentSource = sources.find((s) => s.kind === sourceKind) ?? sources[0]!;

  return (
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      <Popover.Trigger asChild>
        <button
          type="button"
          className={`icon-button project-switcher-trigger${selectedProjectId ? ' is-filtered' : ''}`}
          aria-label={t('desktop.sidechats.projects')}
          aria-expanded={open}
          disabled={disabled}
        >
          <Icon name="folder" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          className={`project-switcher-popover is-${view}`}
          side="bottom"
          align="start"
          sideOffset={6}
          collisionPadding={12}
          onKeyDown={view === 'list' ? handleListKey : undefined}
          onOpenAutoFocus={(event) => event.preventDefault()}
        >
          {view === 'list' && (
            <>
              <div className="project-switcher-search">
                <Icon name="search" />
                <input
                  ref={searchRef}
                  type="search"
                  aria-label={t('desktop.sidechats.searchProjects')}
                  className="project-switcher-input"
                  value={search}
                  placeholder={t('desktop.sidechats.searchProjects')}
                  onChange={(event) => setSearch(event.target.value)}
                />
              </div>
              <div className="project-switcher-body">
                <button
                  type="button"
                  className="project-switcher-item"
                  onClick={() => {
                    setSearch('');
                    setActiveIndex(0);
                    setView('sources');
                  }}
                >
                  <span className="project-switcher-icon-wrap">
                    <span className="project-switcher-icon">
                      <Icon name="plus" />
                    </span>
                  </span>
                  <span className="project-switcher-label">
                    {t('desktop.sidechats.addProject')}
                  </span>
                </button>
                <button
                  type="button"
                  className={`project-switcher-item${selectedProjectId === null ? ' is-selected' : ''}`}
                  onClick={() => {
                    onSelectProject(null);
                    onOpenChange(false);
                  }}
                >
                  <span className="project-switcher-icon-wrap">
                    <span className="project-switcher-icon">
                      <Icon name="folder" />
                    </span>
                    {selectedProjectId === null && (
                      <span className="project-switcher-check-badge" aria-hidden="true">
                        <Icon name="check" />
                      </span>
                    )}
                  </span>
                  <span className="project-switcher-label">
                    {t('desktop.sidechats.allProjects')}
                  </span>
                </button>
                {filteredProjects.length > 0 && <div className="project-switcher-divider" />}
                {needle && filteredProjects.length === 0 && (
                  <div role="status" className="project-switcher-section-label">
                    {t('desktop.sidechats.projectNoMatches')}
                  </div>
                )}
                {filteredProjects.map((project) => {
                  const selected = selectedProjectId === project.id;
                  return (
                    <div
                      key={project.id}
                      className={`project-switcher-row${selected ? ' is-selected' : ''}`}
                    >
                      <button
                        type="button"
                        className={`project-switcher-item${selected ? ' is-selected' : ''}`}
                        onClick={() => {
                          onSelectProject(project.id);
                          onOpenChange(false);
                        }}
                      >
                        <span className="project-switcher-icon-wrap">
                          <span
                            className={`project-monogram tone-${projectTone(project.name)}`}
                            aria-hidden="true"
                          >
                            {projectMonogram(project.name)}
                          </span>
                          {selected && (
                            <span className="project-switcher-check-badge" aria-hidden="true">
                              <Icon name="check" />
                            </span>
                          )}
                        </span>
                        <span className="project-switcher-text">
                          <span className="project-switcher-label">{project.name}</span>
                          {project.meta?.path && (
                            <span className="project-switcher-sub">{project.meta.path}</span>
                          )}
                        </span>
                        {project.urgentStatus && (
                          <span
                            className={`sidechat-status-dot is-${project.urgentStatus}`}
                            aria-hidden="true"
                          />
                        )}
                      </button>
                      {project.folder && (
                        <button
                          type="button"
                          className="icon-button project-switcher-more"
                          aria-label={t('desktop.sidechats.manageFolder', { name: project.name })}
                          onClick={(event) => {
                            onOpenChange(false);
                            onManageFolder(project.folder!, event.currentTarget);
                          }}
                        >
                          <Icon name="more" />
                        </button>
                      )}
                    </div>
                  );
                })}
                {onToggleArchived && (showArchived || archivedCount > 0) && (
                  <>
                    <div className="project-switcher-divider" />
                    <button
                      type="button"
                      className={`project-switcher-item${showArchived ? ' is-selected' : ''}`}
                      onClick={() => {
                        onToggleArchived();
                        onOpenChange(false);
                      }}
                    >
                      <span className="project-switcher-icon-wrap">
                        <span className="project-switcher-icon">
                          <Icon name="history" />
                        </span>
                      </span>
                      <span className="project-switcher-label">
                        {t(
                          showArchived
                            ? 'desktop.sidechats.showActive'
                            : 'desktop.sidechats.showArchived',
                        )}
                      </span>
                      {!showArchived && archivedCount > 0 && (
                        <span className="sidechat-t3-count">{archivedCount}</span>
                      )}
                    </button>
                  </>
                )}
              </div>
            </>
          )}

          {view === 'sources' && (
            <>
              <div className="project-switcher-search">
                <button
                  type="button"
                  className="project-switcher-back"
                  aria-label={t('desktop.sidechats.cancel')}
                  onClick={() => {
                    setSearch('');
                    setView('list');
                  }}
                >
                  <Icon name="back" />
                </button>
                <input
                  ref={searchRef}
                  type="search"
                  aria-label={t('desktop.sidechats.search')}
                  className="project-switcher-input"
                  value={search}
                  placeholder={t('desktop.sidechats.search')}
                  onChange={(event) => {
                    setSearch(event.target.value);
                    setActiveIndex(0);
                  }}
                  onKeyDown={(event) => {
                    if (event.nativeEvent.isComposing) return;
                    if (event.key === 'Backspace' && !search) {
                      event.preventDefault();
                      setView('list');
                    } else if (event.key === 'ArrowDown') {
                      event.preventDefault();
                      setActiveIndex((i) =>
                        Math.min(i + 1, Math.max(0, filteredSources.length - 1)),
                      );
                    } else if (event.key === 'ArrowUp') {
                      event.preventDefault();
                      setActiveIndex((i) => Math.max(0, i - 1));
                    } else if (event.key === 'Enter' && filteredSources[activeIndex]) {
                      event.preventDefault();
                      setSourceKind(filteredSources[activeIndex]!.kind);
                      setInputValue('');
                      setCustomName('');
                      setError('');
                      setView('create');
                    }
                  }}
                />
              </div>
              <div className="project-switcher-body">
                <div className="project-switcher-section-label">
                  {t('desktop.sidechats.projectSources')}
                </div>
                {filteredSources.map((src, index) => (
                  <button
                    key={src.kind}
                    type="button"
                    className={`project-switcher-source${index === activeIndex ? ' is-active' : ''}`}
                    onMouseEnter={() => setActiveIndex(index)}
                    onClick={() => {
                      setSourceKind(src.kind);
                      setInputValue('');
                      setCustomName('');
                      setError('');
                      setView('create');
                    }}
                  >
                    <span className="project-switcher-icon-wrap">
                      <span className="project-switcher-icon">
                        <Icon
                          name={src.kind === 'git' || src.kind === 'github' ? 'link' : 'folder'}
                        />
                      </span>
                    </span>
                    <span className="project-switcher-source-title">{src.title}</span>
                    <span className="project-switcher-source-desc">{src.description}</span>
                  </button>
                ))}
              </div>
              <div className="project-switcher-footer">
                <span>
                  <kbd>↑</kbd> <kbd>↓</kbd> Navigate
                </span>
                <span>
                  <kbd>Enter</kbd> Select
                </span>
                <span>
                  <kbd>Backspace</kbd> Back
                </span>
                <span>
                  <kbd>Esc</kbd> Close
                </span>
              </div>
            </>
          )}

          {view === 'create' && (
            <form className="project-create-form" onSubmit={(event) => void submitCreate(event)}>
              <div className="project-switcher-search">
                <button
                  type="button"
                  className="project-switcher-back"
                  aria-label={t('desktop.sidechats.cancel')}
                  onClick={() => setView('sources')}
                >
                  <Icon name="back" />
                </button>
                <span className="project-create-heading">{currentSource.title}</span>
              </div>
              <div className="project-create-fields">
                <label className="project-create-field">
                  <span>
                    {sourceKind === 'new'
                      ? t('desktop.sidechats.folderName')
                      : sourceKind === 'local'
                        ? t('desktop.sidechats.projectLocalPath')
                        : t('desktop.sidechats.projectRepoUrl')}
                  </span>
                  <input
                    type="text"
                    className="project-create-input"
                    autoFocus
                    value={inputValue}
                    placeholder={currentSource.placeholder}
                    onChange={(event) => setInputValue(event.target.value)}
                  />
                </label>
                {sourceKind !== 'new' && (
                  <label className="project-create-field">
                    <span>{t('desktop.sidechats.folderName')}</span>
                    <input
                      type="text"
                      className="project-create-input"
                      value={customName}
                      placeholder={
                        deriveProjectName(sourceKind, inputValue) ||
                        t('desktop.sidechats.projectNamePlaceholder')
                      }
                      onChange={(event) => setCustomName(event.target.value)}
                    />
                  </label>
                )}
                {error && <p className="project-create-error">{error}</p>}
                <div className="project-create-actions">
                  <button
                    type="button"
                    className="project-create-btn is-secondary"
                    onClick={() => setView('sources')}
                  >
                    {t('desktop.sidechats.cancel')}
                  </button>
                  <button type="submit" className="project-create-btn is-primary" disabled={saving}>
                    {saving ? t('desktop.sidechats.saving') : t('desktop.sidechats.create')}
                  </button>
                </div>
              </div>
            </form>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
