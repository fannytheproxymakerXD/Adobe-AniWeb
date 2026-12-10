import { inflateSync, unzipSync } from 'fflate';
import JSZip from 'jszip';

const utf8Strict = new TextDecoder('utf-8', { fatal: true });
const utf8Loose = new TextDecoder('utf-8', { fatal: false });
const win1252Decoder = new TextDecoder('windows-1252', { fatal: false });

function decodeFileName(nameBytes: Uint8Array, isUtf8Flag = true): string {
  try {
    if (isUtf8Flag) {
      return utf8Loose.decode(nameBytes).normalize('NFC');
    }
    try {
      return utf8Strict.decode(nameBytes).normalize('NFC');
    } catch {
      return win1252Decoder.decode(nameBytes).normalize('NFC');
    }
  } catch {
    return String.fromCharCode(...nameBytes).normalize('NFC');
  }
}

function normalizeZipKey(name: string): string {
  return name
    .normalize('NFC')
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '')
    .toLowerCase();
}

function inflateSafe(compressed: Uint8Array): Uint8Array {
  return inflateSync(compressed);
}

interface LocalHeaderInfo {
  offset: number;
  name: string;
  method: number;
  flags: number;
  compSize: number;
  dataStart: number;
}

function scanLocalHeaders(bytes: Uint8Array, view: DataView): LocalHeaderInfo[] {
  const headers: LocalHeaderInfo[] = [];
  let cursor = 0;
  while (cursor <= bytes.length - 30) {
    if (
      bytes[cursor] === 0x50 &&
      bytes[cursor + 1] === 0x4b &&
      bytes[cursor + 2] === 0x03 &&
      bytes[cursor + 3] === 0x04
    ) {
      const flags = view.getUint16(cursor + 6, true);
      const method = view.getUint16(cursor + 8, true);
      const compSize = view.getUint32(cursor + 18, true);
      const nameLen = view.getUint16(cursor + 26, true);
      const extraLen = view.getUint16(cursor + 28, true);
      if (cursor + 30 + nameLen + extraLen <= bytes.length) {
        const isUtf8 = (flags & 0x0800) !== 0;
        const name = decodeFileName(bytes.subarray(cursor + 30, cursor + 30 + nameLen), isUtf8);
        const dataStart = cursor + 30 + nameLen + extraLen;
        headers.push({
          offset: cursor,
          name,
          method,
          flags,
          compSize,
          dataStart,
        });
        if (compSize > 0 && dataStart + compSize <= bytes.length) {
          cursor = dataStart + compSize;
          continue;
        }
        cursor = dataStart;
        continue;
      }
    }
    cursor++;
  }
  return headers;
}

function findNextZipBoundary(bytes: Uint8Array, start: number, fallbackEnd: number): number {
  for (let i = start; i <= fallbackEnd - 4; i++) {
    if (
      bytes[i] === 0x50 &&
      bytes[i + 1] === 0x4b &&
      ((bytes[i + 2] === 0x07 && bytes[i + 3] === 0x08) ||
        (bytes[i + 2] === 0x03 && bytes[i + 3] === 0x04) ||
        (bytes[i + 2] === 0x01 && bytes[i + 3] === 0x02))
    ) {
      return i;
    }
  }
  return fallbackEnd;
}

/**
 * Resiliently extracts a ZIP / XFL .fla archive, bypassing strict End-of-Central-Directory
 * offset checks (such as JSZip's "Corrupted zip: missing 54 bytes" error on Adobe Animate .fla files)
 * and merging Central Directory + Local File Header scans so zero assets are dropped.
 */
export async function extractZipEntriesResilient(buffer: ArrayBuffer): Promise<Map<string, Uint8Array>> {
  const bytes = new Uint8Array(buffer);
  const result = new Map<string, Uint8Array>();
  const seenCanon = new Set<string>();

  const recordEntry = (name: string, data: Uint8Array) => {
    const clean = name.normalize('NFC').replace(/\\/g, '/').replace(/^\.\//, '');
    if (!clean || clean.endsWith('/')) return;
    const canon = normalizeZipKey(clean);
    if (!seenCanon.has(canon)) {
      seenCanon.add(canon);
      result.set(clean, data);
    }
  };

  // Tier 1: fflate unzipSync (handles standard Animate/Mac/Win ZIPs cleanly)
  try {
    const unzipped = unzipSync(bytes);
    const keys = Object.keys(unzipped);
    for (const k of keys) {
      if (!k.endsWith('/')) {
        recordEntry(k, unzipped[k]);
      }
    }
  } catch {
    // Fall through to Tier 2 & Tier 3 recovery
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const localHeaders = scanLocalHeaders(bytes, view);
  const localByCanon = new Map<string, LocalHeaderInfo>();
  for (const lh of localHeaders) {
    if (lh.name.endsWith('/')) continue;
    const canon = normalizeZipKey(lh.name);
    if (!localByCanon.has(canon)) {
      localByCanon.set(canon, lh);
    }
  }

  // Only return early if EVERY local file header was already extracted by Tier 1
  if (
    result.size > 0 &&
    localByCanon.size > 0 &&
    Array.from(localByCanon.keys()).every((canon) => seenCanon.has(canon))
  ) {
    return result;
  }

  // Tier 2: Scan Central Directory entries (PK\x01\x02) and match against verified local headers
  for (let i = 0; i <= bytes.length - 46; i++) {
    if (
      bytes[i] === 0x50 &&
      bytes[i + 1] === 0x4b &&
      bytes[i + 2] === 0x01 &&
      bytes[i + 3] === 0x02
    ) {
      const cdFlags = view.getUint16(i + 8, true);
      const method = view.getUint16(i + 10, true);
      const compSize = view.getUint32(i + 20, true);
      const nameLen = view.getUint16(i + 28, true);
      const extraLen = view.getUint16(i + 30, true);
      const commentLen = view.getUint16(i + 32, true);
      const localOffsetRaw = view.getUint32(i + 42, true);

      if (i + 46 + nameLen > bytes.length) continue;
      const name = decodeFileName(
        bytes.subarray(i + 46, i + 46 + nameLen),
        (cdFlags & 0x0800) !== 0
      );
      const canon = normalizeZipKey(name);

      if (!name.endsWith('/') && !seenCanon.has(canon)) {
        let dataStart = -1;
        if (
          localOffsetRaw + 30 <= bytes.length &&
          bytes[localOffsetRaw] === 0x50 &&
          bytes[localOffsetRaw + 1] === 0x4b &&
          bytes[localOffsetRaw + 2] === 0x03 &&
          bytes[localOffsetRaw + 3] === 0x04
        ) {
          const lFlags = view.getUint16(localOffsetRaw + 6, true);
          const lNameLen = view.getUint16(localOffsetRaw + 26, true);
          const lExtraLen = view.getUint16(localOffsetRaw + 28, true);
          const lName = decodeFileName(
            bytes.subarray(localOffsetRaw + 30, localOffsetRaw + 30 + lNameLen),
            (lFlags & 0x0800) !== 0
          );
          if (normalizeZipKey(lName) === canon) {
            dataStart = localOffsetRaw + 30 + lNameLen + lExtraLen;
          }
        }

        if (dataStart === -1) {
          const matchedLh = localByCanon.get(canon);
          if (matchedLh) {
            dataStart = matchedLh.dataStart;
          }
        }

        if (dataStart >= 0 && dataStart <= bytes.length) {
          const effCompSize = compSize > 0 ? compSize : (localByCanon.get(canon)?.compSize ?? 0);
          const dataEnd =
            effCompSize > 0
              ? Math.min(bytes.length, dataStart + effCompSize)
              : findNextZipBoundary(bytes, dataStart, bytes.length);
          const slice = bytes.subarray(dataStart, dataEnd);
          try {
            if (slice.length === 0 && method === 0) {
              recordEntry(name, new Uint8Array(0));
            } else if (method === 0) {
              recordEntry(name, slice);
            } else if (method === 8) {
              recordEntry(name, inflateSafe(slice));
            }
          } catch {
            if (method === 8) {
              try {
                recordEntry(name, inflateSafe(bytes.subarray(dataStart)));
              } catch {
                // Will retry in Tier 3
              }
            }
          }
        }
      }

      i += 45 + nameLen + extraLen + commentLen;
    }
  }

  // Tier 3: Backfill any missing entries directly from Local File Headers (PK\x03\x04)
  for (let idx = 0; idx < localHeaders.length; idx++) {
    const lh = localHeaders[idx];
    const canon = normalizeZipKey(lh.name);
    if (lh.name.endsWith('/') || seenCanon.has(canon)) continue;

    if (lh.compSize > 0 && lh.dataStart + lh.compSize <= bytes.length) {
      const slice = bytes.subarray(lh.dataStart, lh.dataStart + lh.compSize);
      try {
        if (lh.method === 0) recordEntry(lh.name, slice);
        else if (lh.method === 8) recordEntry(lh.name, inflateSafe(slice));
      } catch {
        if (lh.method === 8) {
          try {
            recordEntry(lh.name, inflateSafe(bytes.subarray(lh.dataStart)));
          } catch {
            // ignore corrupted entry
          }
        }
      }
    } else {
      const nextOffset = idx + 1 < localHeaders.length ? localHeaders[idx + 1].offset : bytes.length;
      const boundary = findNextZipBoundary(bytes, lh.dataStart, Math.max(lh.dataStart, nextOffset));
      const slice = bytes.subarray(lh.dataStart, boundary);
      try {
        if (slice.length === 0) recordEntry(lh.name, new Uint8Array(0));
        else if (lh.method === 0) recordEntry(lh.name, slice);
        else if (lh.method === 8) recordEntry(lh.name, inflateSafe(slice));
      } catch {
        if (lh.method === 8) {
          try {
            recordEntry(lh.name, inflateSafe(bytes.subarray(lh.dataStart)));
          } catch {
            // ignore corrupted entry
          }
        }
      }
    }
  }

  if (result.size > 0) return result;

  // Tier 4: Final fallback to JSZip
  const zip = await JSZip.loadAsync(buffer);
  for (const entry of Object.values(zip.files)) {
    if (!entry.dir) {
      recordEntry(entry.name, await entry.async('uint8array'));
    }
  }
  return result;
}
