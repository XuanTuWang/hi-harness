import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { crc32, inflateRawSync } from 'node:zlib';
import {
  ApplicationError,
  assertAccountScope,
  petAssetsMaxBytes,
  petZipMaxBytes,
  themeImagePath,
  themeMaxImages,
  themeZipMaxBytes,
  type RequestContext,
  type PetPluginManifest,
  type InstalledPetEntry,
} from '@hi-harness/contracts';
import type { readPrivateBytesFile } from '@hi-harness/fs';
export function assetDirectory(root: string, context?: RequestContext) {
  if (!context) throw new ApplicationError('unauthenticated', 'Account required');
  assertAccountScope(context.scope);
  const key = createHash('sha256')
    .update(JSON.stringify([context.scope.tenantId, context.scope.accountId]))
    .digest('hex');
  return join(root, key);
}

export function createArchiveCache<Item>(parseItem: (bytes: Uint8Array, path: string) => Item) {
  // Cache only metadata, never ZIP bytes or decoded images.
  const catalogCache = new Map<string, { revision: string; item: Item | null }>();
  function remember(path: string, revision: string, item: Item | null) {
    if (!catalogCache.has(path) && catalogCache.size >= 64)
      catalogCache.delete(catalogCache.keys().next().value!);
    catalogCache.set(path, { revision, item });
    return item;
  }
  type Archive = NonNullable<Awaited<ReturnType<typeof readPrivateBytesFile>>>;
  function archiveItem(path: string, archive: Archive) {
    const cached = catalogCache.get(path);
    if (cached?.revision === archive.revision) return cached.item;
    return remember(
      path,
      archive.revision,
      archive.bytes.length ? parseItem(archive.bytes, path) : null,
    );
  }

  return { catalogCache, remember, archiveItem };
}
export function readAssetArchive(archive: Uint8Array, kind: 'theme' | 'pet' | 'preferences') {
  const manifestName = kind + '.json';
  const maxBytes = kind === 'pet' ? petZipMaxBytes : themeZipMaxBytes;
  const assetLimit = kind === 'pet' ? petAssetsMaxBytes : maxBytes;
  const assetPattern =
    kind === 'pet' ? /^assets\/[a-zA-Z0-9_-]+\.(?:png|svg|gif)$/ : themeImagePath;
  function invalid(): never {
    throw new ApplicationError('invalid_request', 'Invalid ' + kind + ' archive');
  }
  try {
    if (!archive.length || archive.length > maxBytes) invalid();
    const bytes = Buffer.from(archive.buffer, archive.byteOffset, archive.byteLength);
    // The exchange format has a manifest and its declared images, no ZIP64, links, or directories.
    let end = bytes.length - 22;
    while (end >= Math.max(0, bytes.length - 65557) && bytes.readUInt32LE(end) !== 0x06054b50)
      end--;
    if (
      end < 0 ||
      end + 22 + bytes.readUInt16LE(end + 20) !== bytes.length ||
      bytes.readUInt16LE(end + 4) !== 0 ||
      bytes.readUInt16LE(end + 6) !== 0 ||
      bytes.readUInt16LE(end + 8) !== bytes.readUInt16LE(end + 10) ||
      bytes.readUInt16LE(end + 10) < (kind === 'pet' ? 2 : 1) ||
      bytes.readUInt16LE(end + 10) > (kind === 'pet' ? 34 : themeMaxImages + 1)
    )
      invalid();
    const count = bytes.readUInt16LE(end + 10);
    let imageBytes = 0;
    const cdStart = bytes.readUInt32LE(end + 16);
    let offset = cdStart;
    if (offset + bytes.readUInt32LE(end + 12) !== end) invalid();
    type Entry = {
      name: string;
      method: number;
      checksum: number;
      compressedSize: number;
      uncompressedSize: number;
      max: number;
      localHeaderOffset: number;
      dataStart: number;
      dataEnd: number;
    };
    const entries: Entry[] = [];
    const seen = new Set<string>();
    for (let i = 0; i < count; i++) {
      if (offset + 46 > end || bytes.readUInt32LE(offset) !== 0x02014b50) invalid();
      const flags = bytes.readUInt16LE(offset + 8);
      const method = bytes.readUInt16LE(offset + 10);
      const checksum = bytes.readUInt32LE(offset + 16);
      const compressedSize = bytes.readUInt32LE(offset + 20);
      const uncompressedSize = bytes.readUInt32LE(offset + 24);
      const length = bytes.readUInt16LE(offset + 28);
      const extraLength = bytes.readUInt16LE(offset + 30);
      const commentLength = bytes.readUInt16LE(offset + 32);
      const disk = bytes.readUInt16LE(offset + 34);
      const mode = bytes.readUInt32LE(offset + 38) >>> 16;
      const localHeaderOffset = bytes.readUInt32LE(offset + 42);
      if (offset + 46 + length + extraLength + commentLength > end) invalid();
      const name = bytes.toString('utf8', offset + 46, offset + 46 + length);
      if ((mode & 0xf000) !== 0 && (mode & 0xf000) !== 0x8000) invalid();
      if (seen.has(name) || flags & 1 || disk !== 0 || (method !== 0 && method !== 8)) invalid();
      if (name !== manifestName && !assetPattern.test(name)) invalid();
      const max = name === manifestName ? 64 * 1024 : assetLimit;
      if (method === 0 && compressedSize !== uncompressedSize) invalid();
      if (compressedSize > maxBytes || uncompressedSize > max) invalid();
      if (kind !== 'pet' || name !== manifestName) imageBytes += uncompressedSize;
      if (imageBytes > assetLimit) invalid();
      if (localHeaderOffset + 30 > cdStart || bytes.readUInt32LE(localHeaderOffset) !== 0x04034b50)
        invalid();
      const localFlags = bytes.readUInt16LE(localHeaderOffset + 6);
      const localMethod = bytes.readUInt16LE(localHeaderOffset + 8);
      const localNameLen = bytes.readUInt16LE(localHeaderOffset + 26);
      const localExtraLen = bytes.readUInt16LE(localHeaderOffset + 28);
      const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
      const dataEnd = dataStart + compressedSize;
      if (
        localFlags & 1 ||
        localMethod !== method ||
        localNameLen !== length ||
        dataEnd > cdStart ||
        bytes.toString('utf8', localHeaderOffset + 30, localHeaderOffset + 30 + localNameLen) !==
          name
      )
        invalid();
      if ((localFlags & 8) === 0) {
        if (
          bytes.readUInt32LE(localHeaderOffset + 18) !== compressedSize ||
          bytes.readUInt32LE(localHeaderOffset + 22) !== uncompressedSize
        )
          invalid();
      }
      seen.add(name);
      entries.push({
        name,
        method,
        checksum,
        compressedSize,
        uncompressedSize,
        max,
        localHeaderOffset,
        dataStart,
        dataEnd,
      });
      offset += 46 + length + extraLength + commentLength;
    }
    if (offset !== end || !seen.has(manifestName)) invalid();
    const ordered = [...entries].sort((a, b) => a.localHeaderOffset - b.localHeaderOffset);
    for (let i = 1; i < ordered.length; i++) {
      if (ordered[i - 1]!.dataEnd > ordered[i]!.localHeaderOffset) invalid();
    }
    const files: Record<string, Uint8Array> = Object.create(null) as Record<string, Uint8Array>;
    let extractedBytes = 0;
    for (const entry of entries) {
      const slice = bytes.subarray(entry.dataStart, entry.dataEnd);
      const data =
        entry.method === 0
          ? Uint8Array.from(slice)
          : new Uint8Array(inflateRawSync(slice, { maxOutputLength: entry.max }));
      if (data.length !== entry.uncompressedSize || crc32(data) !== entry.checksum) invalid();
      if (kind !== 'pet' || entry.name !== manifestName) extractedBytes += data.length;
      if (extractedBytes > assetLimit) invalid();
      files[entry.name] = data;
    }
    return files;
  } catch {
    invalid();
  }
}

export function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object')
    return (
      '{' +
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, value]) => JSON.stringify(key) + ':' + canonical(value))
        .join(',') +
      '}'
    );
  return JSON.stringify(value);
}
export function assetContentDigest(
  manifest: PetPluginManifest | import('@hi-harness/contracts').ThemePluginManifest,
  files: InstalledPetEntry['files'],
): string {
  return createHash('sha256')
    .update(
      canonical({
        manifest,
        files: [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)),
      }),
    )
    .digest('hex');
}
