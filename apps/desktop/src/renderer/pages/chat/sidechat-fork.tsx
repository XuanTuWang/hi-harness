import { useEffect, useRef, useState } from 'react';
import type { createChatClient } from '@hi-harness/client-sdk';
import type { ChatSnapshot } from '@hi-harness/contracts';
import { t } from '../../i18n/locale.js';
import { FeedbackToast } from '../../ui/result-toast.js';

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
  const retry = useRef<
    { conversationId: string; messageId: string; requestId: string } | undefined
  >(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  async function open(conversationId: string, messageId?: string) {
    if (!onOpen || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      let result: ChatSnapshot;
      if (messageId) {
        // A lost response must not create a second branch on retry.
        if (
          retry.current?.conversationId !== conversationId ||
          retry.current.messageId !== messageId
        )
          retry.current = { conversationId, messageId, requestId: crypto.randomUUID() };
        result = await client.forkSidechat(retry.current);
        retry.current = undefined;
        window.dispatchEvent(new Event('hh-sidechats-changed'));
      } else {
        result = await client.get(conversationId);
      }
      if (mounted.current) onOpen(result);
    } catch (cause) {
      if (!mounted.current) return;
      if (!messageId) setError(t('desktop.sidechats.openFailed'));
      else if (cause instanceof Error && cause.message === 'unknown_outcome')
        setError(t('desktop.chat.forkUnconfirmed'));
      else setError(t('desktop.chat.forkFailed'));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }
  return {
    busy,
    open,
    feedback: error && (
      <FeedbackToast tone="danger" timeout={0}>
        {error}
      </FeedbackToast>
    ),
  };
}
