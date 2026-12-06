/**
 * "Save event": cut a time range out of the original dashcam files, across
 * clip boundaries, without re-encoding.
 */
import muxjs from 'mux.js';
import type { Clip } from '../clips';
import { headerPackets, keyframeBefore, lastFrameStart, offsetForTime, probeVideo, ptsAfter } from './tsutil';

export type EventFormat = 'mp4' | 'ts';

export interface Piece {
  clip: Clip;
  file: File;
  duration: number;
  /** seconds into the file */
  from: number;
  to: number;
}

/** Clips of one camera that overlap [from, to] (ms), with in-file times. */
export function piecesFor(clips: Clip[], camera: string, from: number, to: number, fileAt: (i: number) => File | undefined): Piece[] {
  const out: Piece[] = [];
  let covered = from;
  for (const clip of clips.filter((c) => c.camera === camera).sort((a, b) => a.start - b.start)) {
    if (clip.end <= covered || clip.start >= to) continue;
    const file = fileAt(clip.file);
    if (!file) continue;
    const a = Math.max(covered, clip.start);
    const b = Math.min(to, clip.end);
    out.push({ clip, file, duration: (clip.end - clip.start) / 1000, from: (a - clip.start) / 1000, to: (b - clip.start) / 1000 });
    covered = b; // overlapping clips: don't repeat footage
  }
  return out;
}

interface Span {
  /** byte range in the file */
  a: number;
  b: number;
  /** seconds into the file where the cut actually starts (the keyframe before `from`) */
  start: number;
}

/** Byte range for a piece, starting on the keyframe at or before its start. */
async function byteRange(p: Piece): Promise<Span> {
  const probe = await probeVideo(p.file);
  if (!probe) return { a: 0, b: p.file.size, start: 0 };
  let a = 0;
  let start = 0;
  if (p.from > 0.05) {
    a = await keyframeBefore(p.file, await offsetForTime(p.file, p.from, p.duration, probe), probe);
    const hit = a > 0 ? await ptsAfter(p.file, a, probe.pid) : undefined;
    start = hit ? Math.max(0, (hit.pts - probe.pts) / 90000) : 0;
    if (!hit) a = 0;
  }
  const b = p.to >= p.duration - 0.1 ? await lastFrameStart(p.file, probe.pid) : await offsetForTime(p.file, p.to, p.duration, probe);
  return { a, b: Math.max(a, b), start };
}

/** Original MPEG-TS bytes, concatenated. Fast and lossless; plays in VLC and most PC players. */
export async function cutTs(pieces: Piece[]): Promise<Blob> {
  const parts: Blob[] = [];
  for (const [i, p] of pieces.entries()) {
    const { a, b } = await byteRange(p);
    if (i === 0 && a > 0) parts.push(await headerPackets(p.file));
    parts.push(p.file.slice(a, b));
  }
  return new Blob(parts, { type: 'video/mp2t' });
}

/**
 * Repackage as MP4 (fragmented). The video and audio are copied as-is: no
 * quality loss. Plays in browsers, QuickTime, Windows, phones.
 */
export async function cutMp4(pieces: Piece[], onProgress?: (f: number) => void): Promise<Blob> {
  const parts: BlobPart[] = [];
  let base = 0; // 90 kHz timeline position where the next piece starts
  let init: Uint8Array | null = null;
  for (const [i, p] of pieces.entries()) {
    const { a, b, start } = await byteRange(p);
    const tm = new muxjs.mp4.Transmuxer({ remux: true, baseMediaDecodeTime: base, keepOriginalTimestamps: false });
    tm.on('data', (seg: { initSegment: Uint8Array; data: Uint8Array }) => {
      if (!init) {
        init = new Uint8Array(seg.initSegment);
        parts.push(init as BlobPart);
      }
      parts.push(new Uint8Array(seg.data) as BlobPart);
    });
    // Read in chunks but flush once per file: mux.js re-sends the previous
    // GOP when a segment doesn't start on a keyframe, which would garble the cut.
    const CH = 8 << 20;
    if (a > 0) tm.push(new Uint8Array(await (await headerPackets(p.file)).arrayBuffer()));
    for (let o = a; o < b; o += CH) {
      tm.push(new Uint8Array(await p.file.slice(o, Math.min(b, o + CH)).arrayBuffer()));
      onProgress?.((i + (0.9 * (o - a)) / Math.max(1, b - a)) / pieces.length);
    }
    tm.flush();
    base += Math.round((p.to - start) * 90000);
  }
  onProgress?.(1);
  return new Blob(parts, { type: 'video/mp4' });
}

/** MP4/MOV sources can't be cut byte-wise here: hand back the whole files. */
export function wholeFiles(pieces: Piece[]): File[] {
  return [...new Set(pieces.map((p) => p.file))];
}
