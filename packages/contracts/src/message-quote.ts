import { z } from 'zod';
import type { ChatMessage, ChatSnapshot } from './chat.js';

export const MessageQuoteInputSchema = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('message'), messageId: z.string().min(1).max(200) }),
  z.strictObject({
    mode: z.literal('selection'),
    messageId: z.string().min(1).max(200),
    text: z.string().min(1).max(32_000),
  }),
]);
export type MessageQuoteInput = z.infer<typeof MessageQuoteInputSchema>;
export interface MessageQuote {
  mode: 'message' | 'selection';
  messageId: string;
  role: 'user' | 'assistant';
  text: string;
  createdAt: string;
}

export function canQuoteMessage(
  message: ChatMessage,
  chat: Pick<ChatSnapshot, 'runId' | 'status'>,
): boolean {
  const isUnfinishedReply =
    message.role === 'assistant' &&
    message.runId !== undefined &&
    message.runId === chat.runId &&
    !['succeeded', 'failed', 'cancelled'].includes(chat.status);
  return (
    !message.sidechatOutcome &&
    Boolean((message.text || message.quote?.text)?.trim()) &&
    message.origin !== 'event' &&
    message.origin !== 'session' &&
    message.source?.kind !== 'goal' &&
    !isUnfinishedReply
  );
}
