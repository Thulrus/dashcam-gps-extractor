/**
 * Main entry point: detect the container, find embedded GPS metadata, and
 * decode it with the matching decoder.
 */
import { ascii, blobSource, indexOf, startsWith, u32be, type ByteSource } from './bytes';
import { demuxTs, detectPacketSize } from './containers/mpegts';
import { listAtoms, looksLikeMp4 } from './containers/mp4';
import { LIGO_JSON_MAGIC, LIGO_MAGIC, processLigoGPS, processLigoJSON } from './decoders/ligogps';
import { newContext, type DecodeContext, type ExtractOptions, type ExtractResult } from './types';

const SKIP = ascii('skip');
const LIGO_TRAILER = ascii('&&&&');

/** Largest non-media atom we read into memory to look for metadata. */
const MAX_META_ATOM = 64 << 20;

export async function extractFile(file: Blob, options: ExtractOptions = {}): Promise<ExtractResult> {
  return extract(blobSource(file), options);
}

export async function extract(src: ByteSource, options: ExtractOptions = {}): Promise<ExtractResult> {
  const ctx = newContext(options);
  const head = await src.read(0, 4096);
  let container: ExtractResult['container'] = 'unknown';
  let duration: number | undefined;

  const packetSize = detectPacketSize(head);
  if (packetSize) {
    container = 'mpeg-ts';
    duration = (await extractTs(ctx, src, packetSize)).duration;
  } else if (looksLikeMp4(head)) {
    container = 'mp4';
    await extractMp4(ctx, src);
  }
  await extractTrailers(ctx, src);

  finish(ctx);
  return {
    points: ctx.points,
    formats: [...ctx.formats],
    container,
    warnings: [...ctx.warnings],
    duration,
  };
}

/** Look for metadata blobs inside an arbitrary chunk of bytes. */
function scanBlock(ctx: DecodeContext, data: Uint8Array, fromTs: boolean): void {
  // LigoGPS binary records: either at the start, or inside a 'skip' atom
  if (startsWith(data, LIGO_MAGIC)) {
    if (startsWith(data, LIGO_JSON_MAGIC)) processLigoJSON(ctx, data);
    else processLigoGPS(ctx, data, 0, fromTs);
    return;
  }
  if (startsWith(data, SKIP) && startsWith(data, LIGO_MAGIC, 8)) {
    processLigoGPS(ctx, data, 8, fromTs);
    return;
  }
  // embedded elsewhere in the block
  const at = indexOf(data, LIGO_MAGIC);
  if (at >= 0) {
    if (startsWith(data, LIGO_JSON_MAGIC, at)) processLigoJSON(ctx, data.subarray(at));
    else processLigoGPS(ctx, data, at, fromTs);
  }
}

async function extractTs(ctx: DecodeContext, src: ByteSource, packetSize: 188 | 192 | 204) {
  return demuxTs(
    src,
    packetSize,
    (pes) => {
      const before = ctx.points.length;
      scanBlock(ctx, pes.data, true);
      // stamp new fixes with their position in the video
      if (pes.videoTime !== undefined) for (let i = before; i < ctx.points.length; i++) ctx.points[i].videoTime = pes.videoTime;
    },
    ctx.options.onProgress,
    ctx.options.signal,
  );
}

async function extractMp4(ctx: DecodeContext, src: ByteSource) {
  const top = await listAtoms(src);
  let done = 0;
  for (const atom of top) {
    if (ctx.options.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    if (atom.type !== 'mdat' && atom.dataSize <= MAX_META_ATOM) {
      const data = await src.read(atom.dataOffset, atom.dataSize);
      scanBlock(ctx, data, false);
    }
    done = atom.offset + atom.dataSize;
    ctx.options.onProgress?.(Math.min(1, done / src.size));
  }
}

/** Trailers appended after the container data (LigoGPS "&&&&"). */
async function extractTrailers(ctx: DecodeContext, src: ByteSource) {
  if (src.size < 16) return;
  const tail = await src.read(src.size - 8, 8);
  if (startsWith(tail, LIGO_TRAILER)) {
    const len = u32be(tail, 4);
    if (len > 8 && len < src.size) {
      const buf = await src.read(src.size - len, len);
      if (startsWith(buf, LIGO_MAGIC, 8)) processLigoGPS(ctx, buf, 8, false);
    }
  }
}

/** Sort, de-duplicate, and drop obviously invalid fixes. */
function finish(ctx: DecodeContext) {
  const pts = ctx.points.filter(
    (p) =>
      Number.isFinite(p.lat) &&
      Number.isFinite(p.lon) &&
      Math.abs(p.lat) <= 90 &&
      Math.abs(p.lon) <= 180 &&
      !(p.lat === 0 && p.lon === 0),
  );
  pts.sort((a, b) => (a.time || 0) - (b.time || 0));
  const out = [];
  for (const p of pts) {
    const prev = out[out.length - 1];
    if (prev && prev.time === p.time && prev.lat === p.lat && prev.lon === p.lon) continue;
    out.push(p);
  }
  ctx.points = out;
}
