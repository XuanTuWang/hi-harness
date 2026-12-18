import { t } from '../../../i18n/locale.js';

export function DecisionKeyHeading({ provider }: { provider: string }) {
  const href =
    provider === 'gemini-decisions'
      ? 'https://aistudio.google.com/apikey'
      : provider === 'openai-decisions'
        ? 'https://platform.openai.com/api-keys'
        : undefined;
  return (
    <span className="settings-key-heading">
      {t('settings.decisionSettings.apiKey')}
      {href && (
        <a className="settings-key-link" href={href} target="_blank" rel="noreferrer">
          {t('setup.openAiKeyLink')}
        </a>
      )}
    </span>
  );
}
