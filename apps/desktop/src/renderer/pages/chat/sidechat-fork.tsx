import { useEffect, useRef, useState } from 'react';
import type { createChatClient } from '@hi-harness/client-sdk';
import type { ChatSnapshot } from '@hi-harness/contracts';
import { t } from '../../i18n/locale.js';
import type { MessageKey } from '../../i18n/locale-messages.js';
import { FeedbackToast } from '../../ui/result-toast.js';

type ForkTarget = { conversationId: string; messageId?: string };

export function ForkIcon() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      aria-hidden="true"
    >
      <circle cx="4" cy="3" r="1.75" />
      <circle cx="12" cy="3" r="1.75" />
      <circle cx="4" cy="13" r="1.75" />
      <path d="M4 5v6m8-6c0 5-8 1-8 6" />
    </svg>
  );
}

export function useSidechatFork(
  client: ReturnType<typeof createChatClient>,
  onOpen?: (snapshot: ChatSnapshot) => void,
) {
  const mounted = useRef(true);
  const requests = useRef(new Map<string, string>());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: MessageKey; unconfirmed?: ForkTarget }>();
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  async function open(target: string | ForkTarget, startNew = false) {
    if (!onOpen || busy || !mounted.current) return;
    setBusy(true);
    setError(undefined);
    try {
      let result: ChatSnapshot;
      if (typeof target === 'string') {
        result = await client.get(target);
      } else {
        // Only explicit recovery can replace a pending request, even after switching chats.
        const key = JSON.stringify([target.conversationId, target.messageId]);
        const requestId = (startNew ? undefined : requests.current.get(key)) ?? crypto.randomUUID();
        requests.current.set(key, requestId);
        result = await client.forkSidechat({ ...target, requestId });
        requests.current.delete(key);
        window.dispatchEvent(new Event('hh-sidechats-changed'));
      }
      if (mounted.current) onOpen(result);
    } catch (cause) {
      if (!mounted.current) return;
      const code =
        cause instanceof Error ? ('code' in cause ? cause.code : cause.message) : undefined;
      if (typeof target === 'string') setError({ message: 'desktop.sidechats.openFailed' });
      else if (code === 'sidechat_running') setError({ message: 'desktop.chat.copyRunning' });
      else if (code === 'unknown_outcome')
        setError({ message: 'desktop.chat.forkUnconfirmed', unconfirmed: target });
      else setError({ message: 'desktop.chat.forkFailed' });
    } finally {
      if (mounted.current) setBusy(false);
    }
  }
  const unconfirmed = error?.unconfirmed;
  return {
    busy,
    openParent: (conversationId: string) => open(conversationId),
    create: (conversationId: string, messageId?: string) =>
      open({ conversationId, ...(messageId && { messageId }) }),
    feedback: error && (
      <FeedbackToast
        tone="danger"
        timeout={0}
        event={error}
        action={
          unconfirmed
            ? {
                children: t('desktop.chat.forkAgain'),
                onPress: () => void open(unconfirmed, true),
              }
            : undefined
        }
      >
        {t(error.message)}
      </FeedbackToast>
    ),
  };
}
