import path from 'node:path';
import { z } from 'zod';
import {
  ApplicationError,
  themeZipMaxBytes,
  type JsonValue,
  type RequestContext,
  type ToolService,
} from '@hi-harness/contracts';
import type { ConversationService } from '@hi-harness/conversations';
import {
  canonicalWorkspaceRoot,
  readWorkspaceBytes,
  toAuthorizedRelativePath,
  WorkspaceReadError,
} from '@hi-harness/fs';
import { themeManifestArchive, type ThemeCatalogPort } from '@hi-harness/plugin-sdk';

const userText = z.string().trim().min(1).max(4096);
const quote = userText.describe(
  "Quote the user's import or switch instruction from this turn. Creating a theme alone does not authorize installation.",
);
const inputs = {
  theme_list: z.strictObject({}).transform(() => ({ action: 'list' as const })),
  theme_import: z
    .strictObject({
      path: z.string().min(1).max(4096),
      apply: z.boolean().default(true),
      userQuote: quote,
    })
    .transform((input) => ({ ...input, action: 'import' as const })),
  theme_delete: z
    .strictObject({
      id: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
      contentDigest: z.string().regex(/^[a-f0-9]{64}$/),
      userQuote: userText.describe(
        'Copy the entire current user message verbatim, including short follow-ups such as “delete this theme” or “try again”. No theme name or ID is required in the message. Do not append one.',
      ),
    })
    .transform((input) => ({ ...input, action: 'delete' as const })),
  theme_apply: z
    .strictObject({ id: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/), userQuote: quote })
    .transform((input) => ({ ...input, action: 'apply' as const })),
};
const descriptions = {
  theme_list: 'List installed HH desktop themes and the locally selected theme.',
  theme_import:
    'On explicit user request, install a local HH theme ZIP or color-only JSON from the current agent workspace. Use an absolute path. Applies by default unless apply is false. Never overwrites a different theme.',
  theme_delete:
    'Remove a custom theme on user request. Resolve references from the conversation and a fresh theme_list. On retry, use the original failed target even if currentId changed. Pass its exact id and contentDigest. Ask only if the target or intent is unclear or the package changed. Never remove built-ins.',
  theme_apply:
    'On explicit user request, switch the HH desktop to an installed ID from theme_list. Report the saved selection. Rendering is not verified.',
};
const definitions = Object.entries(inputs).map(([name, input]) => {
  const { $schema, ...inputSchema } = z.toJSONSchema(input, { io: 'input' });
  return {
    name,
    description: descriptions[name as keyof typeof inputs],
    inputSchema: inputSchema as JsonValue,
  };
});

export function createThemeTools(
  themes: ThemeCatalogPort,
  conversations: () => Pick<ConversationService, 'get' | 'humanInputsForRun'>,
  workspace: (ctx: RequestContext) => Promise<string>,
): ToolService {
  return {
    async list() {
      return definitions;
    },
    async invoke(ctx, { name, callId, input, origin }) {
      const result = (output: JsonValue, isError = false) => ({ callId, isError, output });
      const parsed =
        Object.hasOwn(inputs, name) && inputs[name as keyof typeof inputs].safeParse(input);
      if (!parsed || !parsed.success) return result({ error: 'invalid_input' }, true);
      try {
        if (!origin || origin.freshBackground || origin.goalSession || origin.backgroundTask)
          return result({ error: 'main_chat_required' }, true);
        const store = conversations();
        const chat = await store.get(ctx, origin.conversationId);
        if ((chat.purpose ?? 'main') !== 'main' || chat.goalId)
          return result({ error: 'main_chat_required' }, true);
        const args = parsed.data;
        if (args.action === 'list') {
          const { items, currentId } = await themes.catalog(ctx);
          return result({
            currentId,
            items: items.map(({ manifest, builtin, contentDigest, invalid }) => ({
              ...(invalid ? { invalid: true } : {}),
              id: manifest.id,
              name: manifest.name,
              ...(manifest.localization
                ? { localization: manifest.localization as unknown as JsonValue }
                : {}),
              builtin,
              contentDigest,
            })),
          });
        }
        const messages = await store.humanInputsForRun(ctx, origin.conversationId, origin.runId);
        const instruction = messages.some((m) => {
          const text = m.displayText ?? m.text;
          return args.action === 'delete'
            ? text.trim() === args.userQuote
            : text.includes(args.userQuote);
        });
        if (!instruction) return result({ error: 'direct_user_instruction_required' }, true);
        let item;
        if (args.action === 'import') {
          const workspaceRoot = await workspace(ctx);
          const rawRoots = path.isAbsolute(args.path)
            ? [origin.artifactRoot, workspaceRoot]
            : [workspaceRoot, origin.artifactRoot];
          const candidates: { root: string; relative: string }[] = [];
          const seen = new Set<string>();
          for (const base of rawRoots) {
            if (!base) continue;
            const variants = [base];
            const canonical = await canonicalWorkspaceRoot(base).catch(() => undefined);
            if (canonical && canonical !== base) variants.push(canonical);
            for (const root of variants) {
              const relative = toAuthorizedRelativePath(root, args.path);
              if (!relative) continue;
              const key = root + '\0' + relative;
              if (seen.has(key)) continue;
              seen.add(key);
              candidates.push({ root, relative });
            }
          }
          const allowed = candidates.filter(({ relative }) => /[.](json|zip)$/i.test(relative));
          if (!allowed.length) return result({ error: 'use_workspace_zip_or_json' }, true);
          let bytes: Uint8Array | null = null;
          let json = false;
          for (const { root, relative } of allowed) {
            const isJson = /[.]json$/i.test(relative);
            try {
              bytes = await readWorkspaceBytes(root, relative, isJson ? 65536 : themeZipMaxBytes);
              json = isJson;
              break;
            } catch (error) {
              if (error instanceof WorkspaceReadError && error.code === 'not_found') continue;
              bytes = null;
              break;
            }
          }
          if (!bytes) return result({ error: 'cannot_read_workspace_theme' }, true);
          item = await themes.importArchive(ctx, json ? themeManifestArchive(bytes) : bytes, null);
          if (!args.apply)
            return result({ id: item.manifest.id, installed: true, selected: false });
        } else {
          item = (await themes.catalog(ctx)).items.find((i) => i.manifest.id === args.id);
          if (!item) return result({ error: 'theme_not_found' }, true);
          if (args.action === 'delete') {
            if (item.builtin) return result({ error: 'builtin_theme' }, true);
            await themes.remove(ctx, args.id, args.contentDigest);
            return result({ id: args.id, deleted: true });
          }
        }
        const id = item.manifest.id;
        if (item.invalid) return result({ error: 'invalid_theme_package' }, true);
        await themes.apply(ctx, id, item.contentDigest);
        return result({ id, installed: true, selected: true, currentId: id });
      } catch (error) {
        if (error instanceof ApplicationError)
          return result({ error: error.code, message: error.message }, true);
        throw error;
      }
    },
  };
}
