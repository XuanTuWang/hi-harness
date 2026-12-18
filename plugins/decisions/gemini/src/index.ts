import { z } from 'zod';
import {
  DecisionProviderError,
  DecisionTagSchema,
  type DecisionProvider,
} from '@hi-harness/contracts';
import {
  boundedDecisionRequest,
  captureTokenUsage,
  createDecisionHttpClient,
  decisionHttpFields,
  renderDecisionChoices,
  type DecisionProviderPlugin,
} from '@hi-harness/plugin-sdk';

const endpoint = 'https://generativelanguage.googleapis.com/v1beta/decisions';
const model = 'gemini-decision-2';
const configSchema = z.strictObject({
  ...decisionHttpFields,
  endpoint: decisionHttpFields.endpoint.default(endpoint),
  model: z.string().trim().min(1).default(model),
  token: decisionHttpFields.token.unwrap(),
});

const probability = z.number().min(0).max(1);
const responseSchema = z.object({
  answers: z.record(
    z.string(),
    z.object({
      type: z.literal('choice'),
      choice: DecisionTagSchema,
      probabilities: z.record(z.string(), probability),
      confidence: probability,
    }),
  ),
  usage: z
    .object({
      total_input_tokens: z.int().nonnegative(),
      total_output_tokens: z.int().nonnegative().default(0),
    })
    .optional(),
});

export function createGeminiDecisionProvider(
  config: z.input<typeof configSchema>,
): DecisionProvider {
  const parsed = configSchema.parse(config);
  const post = createDecisionHttpClient(parsed, { 'x-goog-api-key': parsed.token });
  return {
    supportsMemoryQuestion: true,
    async evaluate(context, _invocation, recordRequest) {
      const count = context.questions.length + (context.memoryQuestions?.length ?? 0);
      if (!count) return {};
      if (count > 1000) throw new DecisionProviderError('input_too_large');
      const questions = await renderDecisionChoices(
        context.questions,
        context.memoryQuestions,
        context.memoryCriteria,
      );
      if (new Set(questions.map((q) => q.id)).size !== count)
        throw new DecisionProviderError('invalid_response');

      // Host IDs can contain characters outside the API's 64-character ASCII key format.
      const keyed = questions.map(({ id, instructions, criteria }, index) => ({
        id,
        key: 'q' + index,
        question: { type: 'choice', instructions, criteria },
      }));
      const body = boundedDecisionRequest(context.state, keyed, (input, items) => ({
        model: parsed.model,
        input,
        questions: Object.fromEntries(items.map(({ key, question }) => [key, question])),
      }));
      const result = responseSchema.safeParse(await post(body, recordRequest));
      if (!result.success) throw new DecisionProviderError('invalid_response');
      const { answers, usage } = result.data;
      if (usage)
        captureTokenUsage(
          {
            inputTokens: usage.total_input_tokens,
            outputTokens: usage.total_output_tokens,
          },
          parsed.model,
          'gemini-decisions',
        );
      if (Object.keys(answers).length !== count)
        throw new DecisionProviderError('invalid_response');
      return Object.fromEntries(
        keyed.map(({ id, key, question }) => {
          const answer = answers[key];
          const options = Object.keys(question.criteria);
          if (
            !answer ||
            !Object.hasOwn(question.criteria, answer.choice) ||
            Object.keys(answer.probabilities).length !== options.length ||
            !options.every((option) => Object.hasOwn(answer.probabilities, option))
          )
            throw new DecisionProviderError('invalid_response');
          return [id, answer.choice];
        }),
      );
    },
  };
}

export const decisionPlugin: DecisionProviderPlugin = {
  manifest: {
    id: 'gemini-decisions',
    name: 'Gemini Decisions',
    description: '使用 Gemini 判断事件是否需要跟进，以及哪些信息值得记住。',
    kind: 'decision',
    localization: {
      defaultLocale: 'zh-CN',
      translations: {
        en: {
          name: 'Gemini Decisions',
          description: 'Use Gemini to decide which events to act on and which details to remember.',
        },
      },
    },
    version: '0.0.0',
    contractVersion: 1,
    implementation: 'implemented',
  },
  desktop: {
    label: 'Gemini Decisions',
    description: '使用 Google 的 Gemini Decisions API。',
    authentication: 'token',
    defaultModel: model,
    defaultEndpoint: endpoint,
  },
  parseConfig(value) {
    const result = configSchema.safeParse(value);
    if (!result.success) throw new Error('Invalid Gemini Decisions configuration');
    return result.data;
  },
  create: (config) => createGeminiDecisionProvider(configSchema.parse(config)),
};
