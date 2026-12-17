import { z } from 'zod';
import { OutputReviewModelSchema } from './output.js';
import type { RuntimeKind } from './runtime.js';

const id = z.string().min(1).max(200);
const name = z.string().trim().min(1).max(120);

export const ForkSidechatSchema = z.strictObject({
  action: z.literal('fork'),
  conversationId: id,
  /** Omit to copy the entire chat. Otherwise fork through this saved reply. */
  messageId: id.optional(),
  requestId: z.uuid(),
  title: name.optional(),
});
export type ForkSidechatInput = z.infer<typeof ForkSidechatSchema>;

export const SidechatTitleSettingsSchema = z.strictObject({
  model: OutputReviewModelSchema.nullable(),
});
export type SidechatTitleSettings = z.infer<typeof SidechatTitleSettingsSchema>;

/** hi harness folders organize conversations; they are unrelated to native projects or directories. */
export const SidechatCommandSchema = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('folder-create'),
    folderId: id,
    name,
    parentId: id.nullable().optional(),
  }),
  z.strictObject({ action: z.literal('folder-rename'), folderId: id, name }),
  z.strictObject({ action: z.literal('folder-move'), folderId: id, parentId: id.nullable() }),
  z.strictObject({ action: z.literal('folder-delete'), folderId: id }),
  z.strictObject({ action: z.literal('rename'), conversationId: id, name }),
  z.strictObject({ action: z.literal('move'), conversationId: id, folderId: id.nullable() }),
  z.strictObject({ action: z.literal('archive'), conversationId: id, archived: z.boolean() }),
]);
export type SidechatCommand = z.infer<typeof SidechatCommandSchema>;
export interface SidechatFolder {
  id: string;
  name: string;
  parentId: string | null;
}
export interface SidechatSummary {
  conversationId: string;
  canCopy?: true;
  title: string;
  profileId: string;
  folderId: string | null;
  archived: boolean;
  createdAt: string;
}
export interface SidechatWorkspace {
  nextCursor?: string;
  /** Existing bindings whose origin could not yet be verified. No external history is imported. */
  pendingOrigins: number;
  folders: SidechatFolder[];
  sessions: SidechatSummary[];
  sources: { profileId: string; kind: RuntimeKind }[];
}
