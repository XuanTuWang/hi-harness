import { isModelUsagePage } from '../models/model-usage-navigation.js';
import './settings-navigation.css';
import { t } from '../../i18n/locale.js';
import type { MessageKey } from '../../i18n/locale-messages.js';
import { createPortal } from 'react-dom';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Icon, IconButton, SettingsDetailContext, type IconName } from '../../ui/components.js';
import { PluginIcon, type PluginUiItem } from '../plugins/plugin-ui.js';

export const settingsNavigation = [
  ['about', 'settings.nav.general', 'gear'],
  ['appearance', 'settings.nav.appearance', 'moon'],
  ['devices', 'settings.nav.devices', 'link'],
  ['output-rules', 'settings.output.title', 'file-check'],
  ['connections', 'settings.nav.connections', 'plug-connection'],
  ['runtime', 'settings.nav.runtime', 'terminal'],
  ['models', 'settings.nav.models', 'chip'],
  ['model-usage', 'settings.nav.usage', 'chart'],
  ['memory-store', 'settings.nav.memory', 'memory'],
  ['skills', 'settings.nav.skills', 'wrench'],
  ['pets', 'settings.nav.pets', 'robot-companion'],
  ['plugins', 'settings.nav.plugins', 'puzzle'],
  ['activity', 'settings.nav.activity', 'history'],
  ['storage-space', 'settings.nav.storage', 'storage'],
] as const satisfies readonly (readonly [string, MessageKey, IconName])[];

// Keep links to the former settings tab working.
export const normalizeSettingsPage = (page: string) => (page === 'harness' ? 'runtime' : page);

export const isSettingsPage = (page: string) =>
  settingsNavigation.some(([id]) => id === page) || isModelUsagePage(page) || page.includes(':');

const SettingsHeadingSlot = createContext<HTMLSpanElement | null>(null);

export function SettingsListCount({ children }: { children: ReactNode }) {
  const slot = useContext(SettingsHeadingSlot);
  return slot ? createPortal(children, slot) : <small>{children}</small>;
}

export function SettingsDialog({
  page,
  onNavigate,
  onClose,
  children,
  extraPages,
  connectionsNeedAttention,
  storageSpaceAvailable,
  headingActions,
  runtimeCountRef,
  detailHostRef,
}: {
  page: string;
  onNavigate(page: string): void;
  onClose(): void;
  children: ReactNode;
  extraPages: PluginUiItem[];
  connectionsNeedAttention?: boolean;
  storageSpaceAvailable: boolean;
  headingActions?: ReactNode;
  detailHostRef(slot: HTMLDivElement | null): void;
  runtimeCountRef(slot: HTMLSpanElement | null): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const [headingSlot, setHeadingSlot] = useState<HTMLSpanElement | null>(null);
  useLayoutEffect(() => {
    const previous = document.activeElement;
    const element = dialog.current!;
    element.showModal();
    title.current?.focus({ preventScroll: true });
    return () => {
      element.close();
      if (previous instanceof HTMLElement && previous.isConnected)
        previous.focus({ preventScroll: true });
    };
  }, []);
  const navigation = useContext(SettingsDetailContext)!;
  const returnOrClose = useCallback(() => {
    const back =
      navigation.host?.lastElementChild?.querySelector<HTMLButtonElement>('.settings-back');
    if (back) back.click();
    else onClose();
  }, [navigation.host, onClose]);
  useEffect(() => {
    const element = dialog.current!;
    // A native dialog can receive a non-cancelable close request after repeated Escape presses.
    const handleKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) returnOrClose();
    };
    element.addEventListener('keydown', handleKey);
    return () => element.removeEventListener('keydown', handleKey);
  }, [returnOrClose]);
  function selectCategory(id: string) {
    if (id === page) {
      const backButtons = navigation.host?.querySelectorAll<HTMLButtonElement>('.settings-back');
      Array.from(backButtons ?? [])
        .reverse()
        .forEach((button) => button.click());
    }
    onNavigate(id);
  }
  const category = isModelUsagePage(page) ? 'model-usage' : page;
  const pageLabel = settingsNavigation.find(([id]) => id === category)?.[1];
  return (
    <dialog
      ref={dialog}
      className={'settings-dialog' + (category === 'model-usage' ? ' model-usage-dialog' : '')}
      aria-labelledby="settings-title"
      onCancel={(event) => {
        event.preventDefault();
        event.stopPropagation();
        returnOrClose();
      }}
      onClick={(event) => {
        if (event.target === dialog.current) onClose();
      }}
    >
      <div className="settings-layout">
        <aside className="settings-sidebar">
          <h1 id="settings-title" ref={title} tabIndex={-1}>
            {t('settings.title')}
          </h1>
          <nav aria-label={t('settings.categories')}>
            {settingsNavigation
              .filter(([id]) => id !== 'storage-space' || storageSpaceAvailable)
              .map(([id, label, icon]) => (
                <button
                  key={id}
                  aria-current={category === id ? 'page' : undefined}
                  onClick={() => selectCategory(id)}
                >
                  <Icon name={icon} />
                  {t(label)}
                  {id === 'connections' && connectionsNeedAttention && (
                    <span
                      className="unread-dot"
                      role="img"
                      aria-label={t('settings.nav.connectorAttention')}
                    />
                  )}
                </button>
              ))}
            {extraPages.map((item) => (
              <button
                key={item.id}
                aria-current={page === item.id ? 'page' : undefined}
                onClick={() => selectCategory(item.id)}
              >
                {item.icon ? <PluginIcon item={item} /> : <Icon name="apps" />}
                {item.label}
              </button>
            ))}
          </nav>
        </aside>
        <div className="settings-content">
          <header className="settings-heading">
            <h2>
              {pageLabel
                ? t(pageLabel)
                : (extraPages.find((item) => item.id === page)?.label ?? t('settings.extension'))}
            </h2>
            <span
              className="settings-list-count"
              ref={page === 'runtime' ? runtimeCountRef : setHeadingSlot}
            />
            <div className="settings-heading-actions">
              {headingActions}
              <IconButton label={t('settings.close')} icon="close" onClick={onClose} />
            </div>
          </header>
          <div className="settings-body" key={category}>
            <SettingsHeadingSlot.Provider value={headingSlot}>
              {children}
            </SettingsHeadingSlot.Provider>
          </div>
          <div className="settings-detail-host" ref={detailHostRef} />
        </div>
      </div>
    </dialog>
  );
}
