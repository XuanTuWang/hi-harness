import { z } from 'zod';

// A native userMessage may include instructions compiled by the sending
// client. Only the terminal's separate input history can attest to typed text.
const plainInput = z.object({
  startedAtMs: z.number().int().nonnegative(),
  content: z.tuple([
    z.object({
      type: z.literal('text'),
      text: z.string().max(32_000),
      text_elements: z.tuple([]),
    }),
  ]),
});

// Input times have second precision. Keep the key for older turns too, so
// a page boundary cannot let a new turn claim the last known turn's input.
export type QuestionInput = { key: string; verifiedText?: string };

export async function questionInputs(
  readInputs: () => Promise<string[]>,
  threadId: string,
  turns: readonly { id?: string | undefined; items: unknown[] }[],
  start: number,
) {
  const inputs = new Map<string, QuestionInput>();
  const candidates = new Map<number, { input: QuestionInput; text: string } | null>();
  for (const [index, turn] of turns.entries()) {
    if (!turn.id) continue;
    const messages = turn.items.filter(
      (item) => item && typeof item === 'object' && 'type' in item && item.type === 'userMessage',
    );
    if (messages.length !== 1) continue;
    const parsed = plainInput.safeParse(messages[0]);
    if (!parsed.success) continue;
    const second = Math.floor(parsed.data.startedAtMs / 1000);
    const input = { key: String(second) };
    inputs.set(turn.id, input);
    const text = parsed.data.content[0].text;
    if (
      index < start ||
      candidates.has(second) ||
      !text.trim() ||
      text.includes('/.hh-attachments/')
    )
      candidates.set(second, null);
    else candidates.set(second, { input, text });
  }
  if (![...candidates.values()].some(Boolean)) return inputs;
  try {
    const seen = new Set<number>();
    for (const line of await readInputs()) {
      const entry: { session_id?: unknown; ts?: unknown; text?: unknown } = JSON.parse(line);
      if (entry?.session_id !== threadId || typeof entry.ts !== 'number') continue;
      const candidate = candidates.get(entry.ts);
      if (!candidate) continue;
      if (!seen.has(entry.ts) && entry.text === candidate.text)
        candidate.input.verifiedText = entry.text;
      else delete candidate.input.verifiedText;
      seen.add(entry.ts);
    }
  } catch {
    // A malformed or unavailable input log must not prevent reply sync.
    for (const input of inputs.values()) delete input.verifiedText;
  }
  return inputs;
}
