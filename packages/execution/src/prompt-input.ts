import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ContextPack } from '@hi-harness/contracts';
import {
  CHAT_ATTACHMENT_MAX_BYTES,
  CHAT_ATTACHMENT_MAX_PER_MESSAGE,
  extractAttachmentLinks,
} from '@hi-harness/contracts/chat-attachment';
import {
  canonicalWorkspaceRoot,
  readWorkspaceBytes,
  statWorkspaceFile,
  WorkspaceReadError,
} from '@hi-harness/fs';
import type { HarnessInfo, PromptInputBlock } from '@hi-harness/harness-adapter';

const maxInlineImageBytes = 40 * 1024 * 1024;
const mimeTypes: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.md': 'text/markdown',
  '.txt': 'text/plain',
  '.json': 'application/json',
  '.pdf': 'application/pdf',
  '.csv': 'text/csv',
  '.ts': 'text/typescript',
  '.tsx': 'text/typescript',
  '.js': 'text/javascript',
  '.jsx': 'text/javascript',
};

function guessMimeType(name: string): string | undefined {
  return mimeTypes[extname(name).toLowerCase()];
}

async function resolveAttachmentLocation(
  workspace: string | undefined,
  candidatePath: string,
  maxReadableBytes?: number,
) {
  if (!workspace || !isAbsolute(candidatePath)) return undefined;
  try {
    const root = await canonicalWorkspaceRoot(workspace);
    const normalized = resolve(candidatePath).replaceAll('\\', '/');
    const marker = '/.hh-attachments/';
    const pos = normalized.indexOf(marker);
    const relativeCandidate =
      pos >= 0
        ? normalized.slice(pos + marker.length)
        : relative(join(root, '.hh-attachments'), normalized);
    if (!relativeCandidate || relativeCandidate.startsWith('..') || isAbsolute(relativeCandidate))
      return undefined;
    const relativePath = '.hh-attachments' + sep + relativeCandidate.replaceAll('/', sep);
    const { resolvedPath, sizeBytes } = await statWorkspaceFile(
      root,
      relativePath,
      maxReadableBytes,
    );
    return { root, relativePath, resolved: resolvedPath, sizeBytes };
  } catch (error) {
    if (error instanceof WorkspaceReadError && error.code === 'too_large') throw error;
    return undefined;
  }
}

export type PreparedPromptInput =
  | { kind: 'plain' }
  | { kind: 'blocks'; blocks: PromptInputBlock[]; historyUserText?: string }
  | {
      kind: 'rejected';
      failureReason: 'image_input_unsupported' | 'image_input_unavailable' | 'image_input_limit';
    };

export async function preparePromptInput(
  { instruction, turnAttachments, agentDefinition, historyUserRange }: ContextPack,
  { capabilities }: HarnessInfo,
): Promise<PreparedPromptInput> {
  if (!turnAttachments?.length || (!capabilities.resourceLinks && !capabilities.imageInput))
    return { kind: 'plain' };
  const images = new Set<string>();
  const attachments = [];
  let inlineBytes = 0;
  const linkImages = capabilities.imageResourceLinks && capabilities.resourceLinks;

  try {
    // Validate the whole batch before allocating any Base64 payloads.
    for (const attachment of turnAttachments) {
      const isImage = attachment.kind === 'image';
      const mimeType = guessMimeType(attachment.name);
      if (isImage && (!mimeType?.startsWith('image/') || (!capabilities.imageInput && !linkImages)))
        return { kind: 'rejected', failureReason: 'image_input_unsupported' };
      if (!isImage && !capabilities.resourceLinks) continue;
      const location = await resolveAttachmentLocation(
        agentDefinition?.workspace,
        attachment.path,
        isImage ? CHAT_ATTACHMENT_MAX_BYTES : undefined,
      );
      if (!location) {
        if (isImage) return { kind: 'rejected', failureReason: 'image_input_unavailable' };
        continue;
      }
      if (isImage) {
        if (images.has(location.resolved)) continue;
        images.add(location.resolved);
        if (capabilities.imageInput) inlineBytes += location.sizeBytes;
        if (images.size > CHAT_ATTACHMENT_MAX_PER_MESSAGE || inlineBytes > maxInlineImageBytes)
          return { kind: 'rejected', failureReason: 'image_input_limit' };
      }
      attachments.push({ attachment, location, mimeType });
    }
    if (!attachments.length) return { kind: 'plain' };

    const blocks: PromptInputBlock[] = [];
    let text = instruction;
    let historyUserText: string | undefined;
    // Only strip Markdown from the current input if all of its links were delivered.
    // A transformed input can also contain quoted text that must remain intact.
    if (historyUserRange?.length) {
      const { start, length } = historyUserRange;
      const current = extractAttachmentLinks(instruction.slice(start, start + length));
      const sent = new Set(attachments.map(({ attachment }) => attachment.path));
      if (current.attachments.length && current.attachments.every((item) => sent.has(item.path))) {
        historyUserText = current.text;
        text = instruction.slice(0, start) + current.text + instruction.slice(start + length);
      }
    }
    if (text) blocks.push({ type: 'text', text });
    for (const { attachment, location, mimeType } of attachments) {
      const uri = pathToFileURL(location.resolved).href;
      if (attachment.kind === 'image' && capabilities.imageInput && mimeType) {
        // Bound the read too, in case the file grows after validation.
        const bytes = await readWorkspaceBytes(
          location.root,
          location.relativePath,
          location.sizeBytes,
        );
        blocks.push({
          type: 'image',
          data: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64'),
          mimeType,
          uri,
        });
      } else {
        blocks.push({
          type: 'resource_link',
          uri,
          name: attachment.name,
          ...(mimeType ? { mimeType } : {}),
        });
      }
    }
    return { kind: 'blocks', blocks, ...(historyUserText !== undefined && { historyUserText }) };
  } catch (error) {
    if (error instanceof WorkspaceReadError && error.code === 'too_large')
      return { kind: 'rejected', failureReason: 'image_input_limit' };
    return { kind: 'rejected', failureReason: 'image_input_unavailable' };
  }
}
