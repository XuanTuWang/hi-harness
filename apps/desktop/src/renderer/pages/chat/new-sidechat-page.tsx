import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import type { createChatClient } from '@hi-harness/client-sdk';
import type {
  ChatProfile,
  ChatSnapshot,
  RuntimeModelSelection,
  SidechatWorkspace,
} from '@hi-harness/contracts';
import { ModelPicker, type ExecutionSelectionPatch } from '../models/model-picker.js';
import { useModelFavorites } from '../models/model-favorites.js';
import { useRuntimeCatalogs } from '../models/use-runtime-catalogs.js';
import { Icon } from '../../ui/components.js';
import { projectMonogram, projectTone } from './project-picker.js';
import { t } from '../../i18n/locale.js';
import './new-sidechat-page.css';

type Client = ReturnType<typeof createChatClient>;

function queryToTitle(text: string): string {
  const single = text.trim().replace(/\s+/g, ' ');
  return single.length > 36 ? single.slice(0, 36) + '…' : single;
}

export function NewSidechatPage({
  client,
  scopeKey,
  agentName,
  projectId,
  projectName,
  sources,
  harnessRevision,
  modelSettingsRevision,
  onCreated,
  onClearProject,
  onOpenSettings,
}: {
  client: Client;
  scopeKey: string;
  agentName: string;
  projectId?: string | null | undefined;
  projectName?: string | undefined;
  sources: SidechatWorkspace['sources'];
  harnessRevision: number;
  modelSettingsRevision: number;
  onCreated(snapshot: ChatSnapshot): void;
  onClearProject(): void;
  onOpenSettings(page: 'runtime' | 'models'): void;
}) {
  const ordered = useMemo(
    () =>
      [...sources].sort((a, b) => {
        if (a.kind === 'pi' && b.kind !== 'pi') return 1;
        if (b.kind === 'pi' && a.kind !== 'pi') return -1;
        return a.kind.localeCompare(b.kind) || a.profileId.localeCompare(b.profileId);
      }),
    [sources],
  );
  const [profileId, setProfileId] = useState(ordered[0]?.profileId ?? '');
  const [selectedModel, setSelectedModel] = useState<RuntimeModelSelection | undefined>(undefined);
  const [text, setText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const pendingSubmission = useRef<
    | {
        profileId: string;
        text: string;
        clientConversationId: string;
        clientMessageId: string;
      }
    | undefined
  >(undefined);

  const favorites = useModelFavorites(scopeKey);
  const directory = useRuntimeCatalogs(client, scopeKey, harnessRevision, modelSettingsRevision, 0);

  useEffect(() => {
    void directory.loadSelectableProfiles();
  }, [directory.loadSelectableProfiles]);

  const selectableProfiles = useMemo<ChatProfile[]>(() => {
    if (directory.profiles && directory.profiles.length > 0) return directory.profiles;
    return ordered.map((s) => ({
      profileId: s.profileId,
      kind: s.kind,
      hostId: '',
      availability: 'ready',
    }));
  }, [directory.profiles, ordered]);

  const activeProfile =
    selectableProfiles.find((p) => p.profileId === profileId) ?? selectableProfiles[0];
  const activeProfileId = activeProfile?.profileId ?? '';
  const activeKind = activeProfile?.kind ?? '';

  useEffect(() => {
    if (activeProfileId) void directory.ensureCatalog(activeProfileId);
  }, [activeProfileId, directory.ensureCatalog]);

  const activeCatalog = directory.catalogs.get(activeProfileId);
  const effectiveModel = useMemo<RuntimeModelSelection | undefined>(() => {
    if (selectedModel) return selectedModel;
    const models = activeCatalog?.items;
    if (!models?.length) return undefined;
    const fallback = models.find((m) => m.available !== false) ?? models[0];
    if (!fallback) return undefined;
    return {
      id: fallback.id,
      ...(fallback.provider ? { provider: fallback.provider } : {}),
    };
  }, [activeCatalog?.items, selectedModel]);

  function handleSelectExecution(patch: ExecutionSelectionPatch) {
    pendingSubmission.current = undefined;
    setProfileId(patch.profileId);
    setSelectedModel(patch.model ?? undefined);
  }

  async function submit() {
    const trimmed = text.trim();
    if (!trimmed || submitting) return;
    if (!activeProfileId) {
      onOpenSettings('runtime');
      return;
    }
    setSubmitting(true);
    setError('');
    const title = queryToTitle(trimmed);
    // Reuse clientConversationId & clientMessageId across unconfirmed retries
    // so server-side deduplication recovers the original draft instead of creating a duplicate run.
    const existing = pendingSubmission.current;
    const submission =
      existing && existing.profileId === activeProfileId && existing.text === trimmed
        ? existing
        : (pendingSubmission.current = {
            profileId: activeProfileId,
            text: trimmed,
            clientConversationId: crypto.randomUUID(),
            clientMessageId: crypto.randomUUID(),
          });
    const { clientConversationId, clientMessageId } = submission;
    try {
      const draft = await client.createHistoryDraft(activeProfileId, clientConversationId);
      if (effectiveModel) {
        await client.selectRuntime(draft.conversationId, {
          profileId: activeProfileId,
          model: effectiveModel,
        });
      }
      const ops: Promise<unknown>[] = [
        client.manageSidechats({
          action: 'rename',
          conversationId: draft.conversationId,
          name: title,
        }),
      ];
      if (projectId && !projectId.startsWith('repo:')) {
        ops.push(
          client.manageSidechats({
            action: 'move',
            conversationId: draft.conversationId,
            folderId: projectId,
          }),
        );
      }
      void Promise.allSettled(ops);
      await client.send(draft.conversationId, trimmed, clientMessageId, { response: 'receipt' });
      pendingSubmission.current = undefined;
      window.dispatchEvent(new Event('hh-sidechats-changed'));
      const snapshot: ChatSnapshot = {
        ...draft,
        title,
        ...(effectiveModel ? { model: effectiveModel } : {}),
        messages: [
          ...(draft.messages ?? []),
          {
            id: clientMessageId,
            role: 'user',
            text: trimmed,
            createdAt: new Date().toISOString(),
          },
        ],
      };
      onCreated(snapshot);
    } catch {
      setError(t('desktop.sidechats.createUnconfirmed'));
      setSubmitting(false);
    }
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    void submit();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (
      event.key === 'Enter' &&
      !event.shiftKey &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault();
      void submit();
    }
  }

  return (
    <section
      className="chat-view sidechat new-sidechat-page"
      aria-label={t('desktop.sidechats.newChat')}
    >
      <div className="chat-header-controls">
        <div className="sidechat-current-heading">
          {projectName ? (
            <>
              <span className="sidechat-breadcrumb-project">
                <span
                  className={`project-monogram tone-${projectTone(projectName)}`}
                  aria-hidden="true"
                >
                  {projectMonogram(projectName)}
                </span>
                <span>{projectName}</span>
              </span>
              <span className="sidechat-breadcrumb-sep" aria-hidden="true">
                /
              </span>
            </>
          ) : null}
          <span className="sidechat-breadcrumb-title">{t('desktop.sidechats.newChat')}</span>
        </div>
      </div>

      <div className="new-sidechat-center">
        <div className="new-sidechat-stack">
          <div className="new-sidechat-hero">
            <h1>
              {projectName
                ? t('desktop.newSidechat.heroInProject', { projectName, agentName })
                : t('desktop.newSidechat.hero', { agentName })}
            </h1>
            {projectName && (
              <button type="button" className="new-sidechat-sublink" onClick={onClearProject}>
                {t('desktop.newSidechat.withoutProject')}
              </button>
            )}
          </div>

          <form className="composer" onSubmit={handleSubmit}>
            <div className="composer-input-row">
              <textarea
                rows={2}
                autoFocus
                disabled={submitting}
                value={text}
                placeholder={t('desktop.newSidechat.placeholder', { agentName })}
                onChange={(event) => {
                  pendingSubmission.current = undefined;
                  setText(event.target.value);
                }}
                onKeyDown={handleKeyDown}
              />
            </div>
            <div className="composer-settings" aria-busy={submitting}>
              <div className="composer-primary-actions">
                <div
                  className="composer-execution"
                  role="group"
                  aria-label={t('desktop.chat.model')}
                >
                  <div className="composer-model">
                    <ModelPicker
                      profileId={activeProfileId}
                      kind={activeKind}
                      profiles={selectableProfiles}
                      catalogs={directory.catalogs}
                      directoryLoading={directory.directoryLoading}
                      directoryError={directory.directoryError}
                      loadProfiles={directory.loadSelectableProfiles}
                      loadCatalog={directory.ensureCatalog}
                      favorites={favorites}
                      scope="main"
                      label={t('desktop.chat.selectAgentModel')}
                      placeholder={t('desktop.chat.model')}
                      selected={effectiveModel}
                      disabled={submitting}
                      busy={submitting}
                      onSelectExecution={handleSelectExecution}
                      onSettings={onOpenSettings}
                    />
                  </div>
                </div>
                <button
                  type="submit"
                  className="send icon-button"
                  aria-label={t('desktop.chat.send')}
                  data-ui-tooltip={t('desktop.chat.sendEnter')}
                  disabled={!text.trim() || submitting || !activeProfileId}
                >
                  <Icon name="arrow" />
                </button>
              </div>
            </div>
          </form>

          {error && (
            <p role="alert" className="new-sidechat-error">
              {error}
            </p>
          )}
        </div>
      </div>
    </section>
  );
}
