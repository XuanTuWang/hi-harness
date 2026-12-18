import { Icon } from '../../ui/components.js';
import { t } from '../../i18n/locale.js';

export function SidechatCreateMenu({
  disabled,
  onCreateChat,
}: {
  disabled: boolean;
  folderDisabled?: boolean;
  onCreateChat(anchor: HTMLButtonElement): void;
  onCreateFolder?(anchor: HTMLButtonElement): void;
}) {
  return (
    <button
      type="button"
      className="icon-button sidechat-create-trigger"
      aria-label={t('desktop.sidechats.newChat')}
      data-ui-tooltip={t('desktop.sidechats.newChat')}
      disabled={disabled}
      onClick={(event) => onCreateChat(event.currentTarget)}
    >
      <Icon name="plus" />
    </button>
  );
}
