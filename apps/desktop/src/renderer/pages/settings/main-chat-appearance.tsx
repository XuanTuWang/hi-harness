import { FeedbackToast } from '../../ui/result-toast.js';
import { Input } from '@heroui/react/input';
import { useEffect, useId, useState, type CSSProperties, type ReactNode } from 'react';
import { Icon } from '../../ui/components.js';
import { t } from '../../i18n/locale.js';
import { MessagePreview } from '../chat/messages/message-markdown.js';
import { SettingsFormLabel } from './settings-form-row.js';

export const defaultMainChatColor = 'default';
const defaultColorInput = '#ffffff';
const colorPattern = /^#[\da-f]{6}$/i;
const presets = [
  { color: defaultColorInput, darkColor: '#303034', label: 'settings.appearance.white' },
  { color: '#edf4fc', darkColor: '#27364a', label: 'settings.appearance.mistBlue' },
  { color: '#f2eee7', darkColor: '#37312b', label: 'settings.appearance.warmGray' },
  { color: '#edf3ed', darkColor: '#29382e', label: 'settings.appearance.sage' },
  { color: '#f1eef8', darkColor: '#352e44', label: 'settings.appearance.lavender' },
] as const;

export function mainChatColorStyle(color: string): CSSProperties {
  const normalized = color.toLowerCase();
  if (normalized === defaultMainChatColor) {
    return {};
  }
  const channels = [1, 3, 5].map((offset) => {
    const channel = parseInt(normalized.slice(offset, offset + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  const luminance = channels[0]! * 0.2126 + channels[1]! * 0.7152 + channels[2]! * 0.0722;
  const darkColor =
    presets.find((preset) => preset.color === normalized)?.darkColor ??
    `color-mix(in srgb, ${normalized} 19%, var(--navigation))`;
  return {
    '--main-chat-color-light': normalized,
    '--main-chat-color-dark': darkColor,
    '--main-chat-ink-light': luminance > 0.179 ? '#000000' : '#ffffff',
    '--main-chat-ink-dark': 'var(--white)',
  } as CSSProperties;
}

export type MainChatCardContentProps = {
  avatar: ReactNode;
  agentName: string;
  message: string;
};

export function MainChatCardContent({ avatar, agentName, message }: MainChatCardContentProps) {
  return (
    <>
      <span className="main-chat-avatar" aria-hidden="true">
        {avatar}
      </span>
      <span className="main-chat-copy">
        <span className="main-chat-label">{agentName}</span>
        <span className="main-chat-preview">
          <MessagePreview text={message} />
        </span>
      </span>
    </>
  );
}

export function MainChatAppearanceSettings({
  color,
  themeColor,
  onChange,
  ...card
}: MainChatCardContentProps & {
  color: string;
  themeColor: string;
  onChange(color: string): void;
}) {
  const titleId = useId();
  const normalizedColor = color.toLowerCase();
  const inputColor = normalizedColor === defaultMainChatColor ? defaultColorInput : normalizedColor;
  const presetColor = normalizedColor;
  const [draft, setDraft] = useState(inputColor.toUpperCase());
  const [error, setError] = useState('');
  useEffect(() => setDraft(inputColor.toUpperCase()), [inputColor]);

  function change(value: string) {
    const next = value.trim().toLowerCase();
    if (next !== defaultMainChatColor && !colorPattern.test(next)) {
      setError(t('settings.appearance.invalidColor'));
      return;
    }
    try {
      onChange(next);
      setDraft((next === defaultMainChatColor ? defaultColorInput : next).toUpperCase());
      setError('');
    } catch {
      setError(t('settings.appearance.saveFailed'));
    }
  }

  return (
    <section className="settings-general-group main-chat-appearance" aria-labelledby={titleId}>
      <div className="main-chat-appearance-heading">
        <div>
          <SettingsFormLabel as="h3" id={titleId}>
            {t('settings.appearance.chatCard')}
          </SettingsFormLabel>
        </div>
        <button
          type="button"
          className="appearance-reset"
          disabled={color.toLowerCase() === themeColor.toLowerCase()}
          onClick={() => change(themeColor)}
        >
          {t('skin.follow')}
        </button>
      </div>
      <div className="main-chat-appearance-body">
        <div
          className="main-chat-color-preview"
          style={mainChatColorStyle(color)}
          role="group"
          aria-label={t('settings.appearance.preview')}
        >
          <div className="main-chat-preview-rail" aria-hidden="true">
            <span />
            <span />
            <span />
          </div>
          <div className="main-chat-preview-sidebar">
            <span className="main-chat-preview-search" aria-hidden="true" />
            <span className="main-chat-preview-selection">
              <MainChatCardContent {...card} />
            </span>
            <span className="main-chat-preview-placeholder" aria-hidden="true" />
            <span className="main-chat-preview-placeholder" aria-hidden="true" />
          </div>
          <div className="main-chat-preview-workspace" aria-hidden="true">
            <span />
            <span />
          </div>
        </div>
        <div className="main-chat-color-controls">
          <fieldset className="main-chat-color-presets">
            <legend className="visually-hidden">{t('settings.appearance.presets')}</legend>
            {presets.map((preset) => (
              <label key={preset.color}>
                <input
                  type="radio"
                  className="visually-hidden"
                  name="main-chat-color"
                  value={preset.color}
                  checked={presetColor === preset.color}
                  onChange={() => change(preset.color)}
                />
                <span className="main-chat-color-swatch" style={mainChatColorStyle(preset.color)}>
                  {presetColor === preset.color && <Icon name="check" />}
                </span>
                <span>{t(preset.label)}</span>
              </label>
            ))}
          </fieldset>
          <div className="main-chat-custom-color">
            <label>
              <input
                type="color"
                value={inputColor}
                aria-label={t('settings.appearance.custom')}
                onChange={(event) => change(event.target.value)}
              />
              <span>{t('settings.appearance.custom')}</span>
            </label>
            <Input
              variant="secondary"
              type="text"
              className="main-chat-color-hex"
              aria-label={t('settings.appearance.hex')}
              aria-invalid={Boolean(error)}
              aria-describedby={error ? 'main-chat-color-error' : undefined}
              value={draft}
              maxLength={7}
              spellCheck={false}
              onChange={(event) => setDraft(event.target.value)}
              onBlur={() => {
                if (draft.trim().toLowerCase() !== inputColor) change(draft);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') event.currentTarget.blur();
              }}
            />
          </div>
        </div>
      </div>
      {error && (
        <FeedbackToast tone="danger" id="main-chat-color-error">
          {error}
        </FeedbackToast>
      )}
    </section>
  );
}
