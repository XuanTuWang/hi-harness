import { FeedbackToast } from '../../ui/result-toast.js';
import { Checkbox } from '@heroui/react/checkbox';
import { Label } from '@heroui/react/label';
import { TextArea } from '@heroui/react/textarea';
import { localizePluginDisplay } from '@hi-harness/plugin-sdk/browser';
import { desktopLanguage, t } from '../../i18n/locale.js';
import { SettingsFormDialog } from '../settings/settings-form-dialog.js';
import { HoverPopover, useRowPopover } from '../../ui/hover-popover.js';
import { LoadingLabel, LoadingSpinner } from '../../ui/loading.js';
import { useEffect, useState } from 'react';
import {
  grantLabels,
  packageError,
  usePackageCommands,
  type PackageAction,
} from './plugin-commands.js';
import type { JsonValue, PluginCatalogEntry, PluginView } from '@hi-harness/contracts';
import { client } from '../../host/chat-client.js';
import { PluginDetailsDialog } from './plugin-details.js';
import { LocalPluginTrial } from './local-plugin-trial.js';
import type { usePluginUpdates } from './plugin-updates.js';

type PluginAction =
  | PackageAction
  | { kind: 'toggle'; id: string }
  | { kind: 'refresh' | 'trial' | 'configure' | 'uninstall' | 'revoke' | 'stopTrial' };

const stateNames = {
  registered: 'plugins.state.registered',
  enabling: 'plugins.state.enabling',
  enabled: 'plugins.state.enabled',
  disabling: 'plugins.state.disabling',
  error: 'plugins.state.error',
} as const;

const kinds = {
  theme: 'skin.title',
  pet: 'plugins.kind.pet',
  extension: 'plugins.kind.extension',
  channel: 'plugins.kind.channel',
  decision: 'plugins.kind.decision',
  runtime: 'plugins.kind.runtime',
  'agent-definition': 'plugins.kind.agentDefinition',
  storage: 'plugins.kind.storage',
} as const;
export function PluginsPanel({
  onConnections,
  pluginUpdates,
}: {
  onConnections(): void;
  pluginUpdates: ReturnType<typeof usePluginUpdates>;
}) {
  const [catalog, setCatalog] = useState<readonly PluginCatalogEntry[]>();
  const [instances, setInstances] = useState<readonly PluginView[]>([]);
  const [busy, setBusy] = useState<PluginAction>();
  const [error, setError] = useState<{ message: string; blocking?: boolean }>();
  const [notice, setNotice] = useState('');
  const [inspecting, setInspecting] = useState('');
  const [stopping, setStopping] = useState('');
  const [editing, setEditing] = useState<{
    id: string;
    installationId: string | undefined;
    draft: string;
  }>();
  const [uninstalling, setUninstalling] = useState<{
    id: string;
    name: string;
    purge: boolean;
    installationId: string;
  }>();
  const [stale, setStale] = useState(false);
  const disabled = Boolean(busy) || stale;
  const installProgress =
    busy?.kind === 'install' ? <LoadingLabel>{t('plugins.installing')}</LoadingLabel> : undefined;
  const {
    installing,
    setInstalling,
    installSpec,
    setInstallSpec,
    review,
    setReview,
    closeInstall,
    submitInstall,
    confirmPermissions,
    updatePlugin,
  } = usePackageCommands(instances, action, setError, setNotice);
  const detailsFor = useRowPopover();
  const updates = stale ? undefined : pluginUpdates.snapshot;
  const observe = pluginUpdates.observe;
  useEffect(() => {
    if (catalog && !stale) observe(instances);
  }, [catalog, stale, instances, observe]);
  const errorToast = error && (
    <FeedbackToast
      tone="danger"
      blocking={Boolean(error.blocking)}
      onDismiss={() => setError(undefined)}
    >
      {error.message}
    </FeedbackToast>
  );
  async function refresh() {
    try {
      const [list, views] = await Promise.all([client.pluginCatalog(), client.plugins()]);
      setCatalog(list);
      setInstances(views.items);
      setEditing((current) =>
        current &&
        views.items.some(
          (item) =>
            item.manifest.id === current.id && item.installationId === current.installationId,
        )
          ? current
          : undefined,
      );
      setStale(false);
    } catch {
      // A failed read cannot invalidate a confirmed mutation.
      setStale(true);
    }
  }
  useEffect(() => {
    let active = true;
    void Promise.all([client.pluginCatalog(), client.plugins()])
      .then(([list, views]) => {
        if (active) {
          setCatalog(list);
          setInstances(views.items);
        }
      })
      .catch(() => {
        if (active) setStale(true);
      });
    return () => {
      active = false;
    };
  }, []);
  async function refreshList() {
    setBusy({ kind: 'refresh' });
    await refresh();
    setBusy(undefined);
  }
  async function changed() {
    await refresh();
    window.dispatchEvent(new Event('hh-plugins-changed'));
  }
  async function action(
    operation: PluginAction,
    run: () => Promise<void | 'unchanged'>,
  ): Promise<boolean> {
    setBusy(operation);
    setError(undefined);
    setNotice('');
    let refreshNeeded = true;
    try {
      refreshNeeded = (await run()) !== 'unchanged';
      return refreshNeeded;
    } catch (failure) {
      // A lost response can arrive after the Runtime committed the change.
      closeInstall();
      setUninstalling(undefined);
      const code = failure instanceof Error ? failure.message : failure;
      if (code === 'conflict') setEditing(undefined);
      setError(
        code === 'forbidden'
          ? { message: t('plugins.permissionDenied'), blocking: true }
          : {
              message: t(
                code === 'plugin_upgrade_required'
                  ? 'plugins.upgradeRequired'
                  : code === 'conflict'
                    ? 'plugins.installationChanged'
                    : 'plugins.actionUnconfirmed',
              ),
            },
      );
      return false;
    } finally {
      if (refreshNeeded) await changed();
      setBusy(undefined);
    }
  }
  async function saveConfig() {
    if (!editing) return;
    let config: unknown;
    try {
      config = JSON.parse(editing.draft);
      if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error();
    } catch {
      setError({ message: t('plugins.invalidConfig') });
      return;
    }
    const saved = await action({ kind: 'configure' }, async () => {
      await client.configurePlugin(
        editing.id,
        config as Record<string, JsonValue>,
        editing.installationId,
      );
    });
    if (saved) setEditing(undefined);
  }
  const groups = new Map<keyof typeof kinds, PluginCatalogEntry[]>();
  for (const entry of catalog ?? []) {
    const kind = entry.manifest.kind;
    const entries = groups.get(kind);
    if (entries) entries.push(entry);
    else groups.set(kind, [entry]);
  }
  return (
    <section className="page plugin-manager grouped-settings">
      <div className="plugin-actions" style={{ justifyContent: 'flex-end', marginBottom: 12 }}>
        {stale && (
          <button
            type="button"
            className="settings-row-action"
            disabled={Boolean(busy)}
            onClick={() => void refreshList()}
          >
            {t('plugins.retryRefresh')}
          </button>
        )}
        <LocalPluginTrial
          disabled={disabled || !catalog}
          onChanged={async () => {
            setBusy({ kind: 'trial' });
            await changed();
            window.dispatchEvent(new Event('hh-speech-settings-changed'));
            setBusy(undefined);
          }}
        />
        <button
          type="button"
          className="settings-row-action"
          disabled={disabled || !catalog}
          onClick={() => {
            setError(undefined);
            setNotice('');
            setInstalling(true);
          }}
        >
          {t('plugins.install')}
        </button>
      </div>
      {updates?.unavailable && <p className="plugin-note">{t('plugins.autoCheckFailed')}</p>}
      {stale && (
        <FeedbackToast blocking>
          {t(catalog ? 'plugins.refreshError' : 'plugins.loadError')}
        </FeedbackToast>
      )}
      {!editing && !uninstalling && !installing && errorToast}
      {notice && !editing && !uninstalling && !installing && (
        <FeedbackToast tone="default">{notice}</FeedbackToast>
      )}
      {installing && (
        <SettingsFormDialog
          title={t('plugins.installTitle')}
          onClose={() => {
            if (!busy) {
              setError(undefined);
              closeInstall();
            }
          }}
          onSubmit={() => submitInstall(installSpec.trim())}
          submitLabel={installProgress ?? t('plugins.installSubmit')}
          busy={Boolean(busy)}
        >
          <label className="settings-form-field">
            {t('plugins.installPackageLabel')}
            <input
              type="text"
              className="settings-input"
              value={installSpec}
              placeholder={t('plugins.installPlaceholder')}
              onChange={(event) => {
                setInstallSpec(event.target.value);
                setError(undefined);
              }}
              disabled={Boolean(busy)}
              spellCheck={false}
            />
          </label>
          <p className="plugin-note">{t('plugins.trustedCode')}</p>
          {errorToast}
        </SettingsFormDialog>
      )}
      {review && (
        <SettingsFormDialog
          title={t('plugins.reviewPermissions')}
          description={t('plugins.reviewPackage', { name: review.name, version: review.version })}
          onClose={() => {
            if (!busy) setReview(undefined);
          }}
          onSubmit={async () => {
            await confirmPermissions(review);
          }}
          submitLabel={installProgress ?? t(grantLabels[review.action])}
          busy={Boolean(busy)}
        >
          <ul>
            {review.permissions.map((permission) => (
              <li key={permission}>
                <code>{permission}</code>
              </li>
            ))}
          </ul>
          <p className="plugin-note">{t('plugins.trustedCode')}</p>
        </SettingsFormDialog>
      )}
      {!catalog && !stale && (
        <p role="status">
          <LoadingLabel>{t('plugins.loading')}</LoadingLabel>
        </p>
      )}
      {Array.from(groups, ([kind, entries]) => (
        <details
          className="plugin-group settings-group ui-disclosure"
          key={kind}
          open={
            kind === 'extension' ||
            entries.some((entry) => {
              const view = instances.find((item) => item.manifest.id === entry.manifest.id);
              return Boolean(entry.removable || view?.removable || view?.developmentTrial);
            })
          }
        >
          <summary id={`plugins-kind-${kind}`}>
            <span className="plugin-group-title">
              <span>{t(kinds[kind])}</span>
              <small>{entries.length}</small>
            </span>
          </summary>
          <ul className="plugin-list">
            {entries.map((entry) => {
              const view = instances.find((item) => item.manifest.id === entry.manifest.id);
              const installationId = view?.installationId;
              const manifest = localizePluginDisplay(
                view?.manifest ?? entry.manifest,
                desktopLanguage(),
              );
              const locked = view?.configurationSource === 'file';
              const removable =
                Boolean(entry.removable || view?.removable) && !locked && !view?.developmentTrial;
              const missingTarget =
                (removable || Boolean(view?.developmentTrial)) && !installationId;
              const packageName = view?.packageName ?? entry.packageName;
              const updating = busy?.kind === 'update' && busy.installationId === installationId;
              const hint =
                removable &&
                updates?.results.find(
                  (item) =>
                    item.pluginId === manifest.id &&
                    item.name === packageName &&
                    item.currentVersion === manifest.version,
                );
              const enabled = view?.desiredEnabled || view?.state === 'enabled';
              const revoked = Boolean(removable && packageName && view?.details?.revoked.length);
              const state = view
                ? t(stateNames[view.state])
                : entry.installation?.state === 'error'
                  ? t('plugins.state.unavailable')
                  : t('plugins.state.installed');
              const requestReview = async () => {
                setInspecting('');
                if (packageName && installationId && view.details?.revoked.length)
                  setReview({
                    action: 'reapprove',
                    installationId,
                    id: manifest.id,
                    name: packageName,
                    version: manifest.version,
                    permissions: [...view.details.revoked],
                  });
              };
              const name = manifest.name ?? manifest.id;
              const upgradeRequired = view?.error === 'plugin_upgrade_required';
              const issue = Boolean(view?.error || entry.installation?.error);
              const note = locked
                ? t('plugins.fileManaged')
                : enabled
                  ? t('plugins.disableToEdit')
                  : !view && manifest.kind !== 'channel'
                    ? t('plugins.serviceManaged')
                    : null;
              return (
                <li className="plugin-item" key={manifest.id}>
                  <HoverPopover
                    {...detailsFor(manifest.id)}
                    kind="description"
                    className="plugin-details"
                    trigger={
                      <button type="button" className="plugin-identity">
                        <strong>{name}</strong>
                        <small>
                          {manifest.version}
                          {manifest.ui && <> · {t('plugins.hasInterface')}</>}
                          {view?.developmentTrial && <> · {t('plugins.sourceTrial')}</>}
                        </small>
                        {hint && hint.status === 'available' && hint.latestVersion && (
                          <small role="status" className="plugin-update-hint">
                            {t('plugins.updateAvailable', { version: hint.latestVersion })}
                          </small>
                        )}
                        {hint && hint.status === 'failed' && (
                          <small>{packageError(hint.name, hint)}</small>
                        )}
                      </button>
                    }
                  >
                    <p>{manifest.description || manifest.id}</p>
                    {issue && !upgradeRequired && (
                      <p className="runtime-error">{t('plugins.issue')}</p>
                    )}
                    {note && <p className="plugin-note">{note}</p>}
                  </HoverPopover>
                  {upgradeRequired && (
                    <p className="runtime-error">{t('plugins.upgradeRequired')}</p>
                  )}
                  <div className="plugin-actions">
                    <span
                      className={
                        'plugin-state' +
                        (view?.state === 'error' || entry.installation?.state === 'error'
                          ? ' danger'
                          : '')
                      }
                    >
                      {state}
                    </span>
                    <button
                      type="button"
                      className="settings-row-action"
                      aria-label={t('plugins.inspect', { name })}
                      disabled={Boolean(busy)}
                      onClick={() => {
                        setError(undefined);
                        setNotice('');
                        setInspecting(manifest.id);
                      }}
                    >
                      {t('plugins.details')}
                    </button>
                    {view ? (
                      <>
                        <button
                          type="button"
                          className="settings-row-action"
                          disabled={
                            disabled ||
                            locked ||
                            missingTarget ||
                            (upgradeRequired && !enabled) ||
                            manifest.implementation === 'scaffold'
                          }
                          onClick={() =>
                            revoked
                              ? void requestReview()
                              : void action({ kind: 'toggle', id: manifest.id }, async () => {
                                  await client.setPluginEnabled(
                                    manifest.id,
                                    !enabled,
                                    installationId,
                                  );
                                  window.dispatchEvent(new Event('hh-speech-settings-changed'));
                                })
                          }
                        >
                          {(busy?.kind === 'toggle' || busy?.kind === 'reapprove') &&
                          busy.id === manifest.id ? (
                            <LoadingLabel>{t('plugins.working')}</LoadingLabel>
                          ) : (
                            t(
                              revoked
                                ? 'plugins.reapprove'
                                : enabled
                                  ? 'plugins.disable'
                                  : 'plugins.enable',
                            )
                          )}
                        </button>
                        <button
                          type="button"
                          className="settings-row-action"
                          disabled={disabled || locked || enabled || missingTarget}
                          onClick={() => {
                            setError(undefined);
                            setNotice('');
                            setEditing({
                              id: manifest.id,
                              installationId,
                              draft: JSON.stringify(view.config, null, 2),
                            });
                          }}
                        >
                          {t('plugins.configure')}
                        </button>
                      </>
                    ) : (
                      manifest.kind === 'channel' && (
                        <button
                          type="button"
                          className="settings-row-action"
                          onClick={onConnections}
                        >
                          {t('plugins.manageConnections')}
                        </button>
                      )
                    )}
                    {view?.developmentTrial?.removable && installationId && (
                      <button
                        type="button"
                        className="settings-row-action danger"
                        disabled={disabled}
                        onClick={() => {
                          setError(undefined);
                          setNotice('');
                          setStopping(manifest.id);
                        }}
                      >
                        {t('plugins.stopTrial')}
                      </button>
                    )}
                    {removable && packageName && installationId && (
                      <button
                        type="button"
                        className="settings-row-action"
                        disabled={disabled}
                        aria-busy={updating}
                        aria-label={updating ? t('plugins.updating') : undefined}
                        onClick={() => void updatePlugin(packageName, installationId)}
                      >
                        <span className="plugin-update-label">{t('plugins.update')}</span>
                        {updating && <LoadingSpinner />}
                      </button>
                    )}
                    {removable && installationId && (
                      <button
                        type="button"
                        className="settings-row-action danger"
                        disabled={disabled}
                        onClick={() => {
                          setError(undefined);
                          setNotice('');
                          setUninstalling({ id: manifest.id, name, purge: false, installationId });
                        }}
                      >
                        {t('plugins.uninstall')}
                      </button>
                    )}
                  </div>
                  {inspecting === manifest.id && (
                    <PluginDetailsDialog
                      name={name}
                      entry={{ ...entry, manifest }}
                      key={installationId ?? manifest.id}
                      view={view}
                      state={state}
                      note={issue ? t('plugins.issue') : note}
                      busy={Boolean(busy)}
                      stale={stale}
                      onClose={() => setInspecting('')}
                      onRefresh={refreshList}
                      onReview={requestReview}
                      onRevoke={async (permission) => {
                        setInspecting('');
                        if (!installationId) return;
                        await action({ kind: 'revoke' }, async () => {
                          await client.revokePluginPermissions(
                            manifest.id,
                            [permission],
                            installationId,
                          );
                          window.dispatchEvent(new Event('hh-speech-settings-changed'));
                          setNotice(t('plugins.revokedNotice', { name, permission }));
                        });
                      }}
                      onRollback={async (version) => {
                        setInspecting('');
                        if (packageName && installationId)
                          await submitInstall(packageName + '@' + version, undefined, {
                            action: 'rollback',
                            installationId,
                          });
                      }}
                    />
                  )}
                  {stopping === manifest.id && installationId && (
                    <SettingsFormDialog
                      title={t('plugins.stopTrialTitle', { name })}
                      submitLabel={t('plugins.stopTrial')}
                      busy={Boolean(busy)}
                      submitDisabled={stale}
                      onClose={() => setStopping('')}
                      onSubmit={async () => {
                        setStopping('');
                        await action({ kind: 'stopTrial' }, async () => {
                          await client.stopPluginTrial(manifest.id, installationId);
                          window.dispatchEvent(new Event('hh-speech-settings-changed'));
                          setNotice(t('plugins.stoppedTrial', { name }));
                        });
                      }}
                    >
                      <p>{t('plugins.stopTrialHelp')}</p>
                    </SettingsFormDialog>
                  )}
                  {editing?.id === manifest.id && view && (
                    <SettingsFormDialog
                      title={t('plugins.configureName', { name })}
                      onClose={() => {
                        setError(undefined);
                        setEditing(undefined);
                      }}
                      onSubmit={saveConfig}
                      submitLabel={t('plugins.saveConfig')}
                      submitDisabled={stale}
                      busy={Boolean(busy)}
                    >
                      <label className="settings-form-field">
                        {t('plugins.configLabel')}
                        <TextArea
                          variant="secondary"
                          className="plugin-config-input"
                          value={editing.draft}
                          onChange={(event) => {
                            setEditing({ ...editing, draft: event.target.value });
                            setError(undefined);
                          }}
                          rows={6}
                          disabled={Boolean(busy)}
                          spellCheck={false}
                        />
                      </label>
                      <p className="plugin-note">{t('plugins.credentialsHelp')}</p>
                      {errorToast}
                    </SettingsFormDialog>
                  )}
                  {uninstalling?.id === manifest.id && (
                    <SettingsFormDialog
                      title={t('plugins.uninstallName', { name: uninstalling.name })}
                      onClose={() => {
                        if (!busy) {
                          setError(undefined);
                          setUninstalling(undefined);
                        }
                      }}
                      onSubmit={async () => {
                        const { id, name, purge, installationId } = uninstalling;
                        await action({ kind: 'uninstall' }, async () => {
                          const removed = await client.uninstallPlugin(id, {
                            by: 'id',
                            purge,
                            installationId,
                          });
                          window.dispatchEvent(new Event('hh-speech-settings-changed'));
                          setUninstalling(undefined);
                          setNotice(
                            t(
                              removed.data === 'purged'
                                ? 'plugins.uninstallPurged'
                                : 'plugins.uninstallRetained',
                              { name },
                            ),
                          );
                        });
                      }}
                      submitLabel={t('plugins.confirmUninstall')}
                      busy={Boolean(busy)}
                    >
                      <p className="plugin-note">{t('plugins.uninstallConfirm')}</p>
                      <Checkbox
                        isDisabled={Boolean(busy)}
                        isSelected={uninstalling.purge}
                        onChange={(purge) => setUninstalling({ ...uninstalling, purge })}
                      >
                        <Checkbox.Content>
                          <Checkbox.Control>
                            <Checkbox.Indicator />
                          </Checkbox.Control>
                          <Label>{t('plugins.uninstallPurge')}</Label>
                        </Checkbox.Content>
                      </Checkbox>
                      {uninstalling.purge && (
                        <p className="plugin-note">{t('plugins.uninstallPurgeHelp')}</p>
                      )}
                    </SettingsFormDialog>
                  )}
                </li>
              );
            })}
          </ul>
        </details>
      ))}
    </section>
  );
}
