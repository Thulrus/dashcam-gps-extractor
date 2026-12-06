/** Helpers for locating things inside MPEG-TS files by time. */
import { payloadOffset, readPts } from '../gps/containers/mpegts';

export interface TsProbe {
  /** First video PTS (90 kHz). */
  pts: number;
  /** Video PID. */
  pid: number;
  /** H.265 rather than H.264. */
  hevc: boolean;
}

/** First NAL header byte in a PES packet, if it's in this TS packet. */
function firstNal(pkt: Uint8Array, at: number): number | undefined {
  for (let i = at + 9 + pkt[at + 8]; i + 3 < pkt.length; i++) {
    if (pkt[i] === 0 && pkt[i + 1] === 0 && pkt[i + 2] === 1) return pkt[i + 3];
  }
  return undefined;
}

/** First video PTS (90 kHz) and the video PID. */
export async function probeVideo(file: Blob): Promise<TsProbe | undefined> {
  const head = new Uint8Array(await file.slice(0, 1 << 20).arrayBuffer());
  for (let o = 0; o + 188 <= head.length; o += 188) {
    if (head[o] !== 0x47 || !(head[o + 1] & 0x40)) continue;
    const pkt = head.subarray(o, o + 188);
    const at = payloadOffset(pkt);
    if (at < 0) continue;
    const sid = pkt[at + 3];
    if (sid >= 0xe0 && sid <= 0xef) {
      const pts = readPts(pkt, at);
      if (pts === undefined) continue;
      // H.265 streams open with an access unit delimiter (0x46) or VPS (0x40);
      // H.264 with an AUD (0x09) or SPS (0x67)
      const nal = firstNal(pkt, at);
      const hevc = nal !== undefined && (nal >> 1 & 0x3f) >= 32 && (nal >> 1 & 0x3f) <= 40 && (nal & 0x81) === 0;
      return { pts, pid: ((pkt[1] & 0x1f) << 8) | pkt[2], hevc };
    }
  }
  return undefined;
}


/** First video PTS at or after byte `offset` (searching up to 1 MB), with its packet offset. */
export async function ptsAfter(file: Blob, offset: number, pid: number): Promise<{ pts: number; at: number } | undefined> {
  const start = Math.floor(offset / 188) * 188;
  const buf = new Uint8Array(await file.slice(start, start + (1 << 20)).arrayBuffer());
  for (let o = 0; o + 188 <= buf.length; o += 188) {
    if (buf[o] !== 0x47 || !(buf[o + 1] & 0x40) || (((buf[o + 1] & 0x1f) << 8) | buf[o + 2]) !== pid) continue;
    const pkt = buf.subarray(o, o + 188);
    const at = payloadOffset(pkt);
    const pts = at < 0 ? undefined : readPts(pkt, at);
    if (pts !== undefined) return { pts, at: start + o };
  }
  return undefined;
}

/**
 * Byte offset (packet aligned) of the video frame at about `seconds` into the
 * file. Starts from a constant-bitrate guess and refines it with timestamps.
 */
export async function offsetForTime(file: Blob, seconds: number, duration: number, probe: TsProbe): Promise<number> {
  if (seconds <= 0) return 0;
  if (seconds >= duration) return file.size - (file.size % 188);
  const rate = file.size / Math.max(0.1, duration);
  let guess = seconds * rate;
  for (let i = 0; i < 6; i++) {
    const hit = await ptsAfter(file, Math.max(0, Math.min(file.size - 188, guess)), probe.pid);
    if (!hit) break;
    const t = (hit.pts - probe.pts) / 90000;
    if (Math.abs(t - seconds) < 0.2) return hit.at;
    guess += (seconds - t) * rate;
  }
  return Math.max(0, Math.floor(guess / 188) * 188);
}

/** The leading table packets (PAT/PMT…) of the file, so a cut-out piece is self-describing. */
export async function headerPackets(file: Blob): Promise<Blob> {
  const head = new Uint8Array(await file.slice(0, 188 * 32).arrayBuffer());
  let end = 0;
  for (let o = 0; o + 188 <= head.length; o += 188) {
    if (head[o] !== 0x47) break;
    const pkt = head.subarray(o, o + 188);
    const at = payloadOffset(pkt);
    // stop at the first packet that starts audio/video data
    if (at >= 0 && pkt[1] & 0x40 && pkt[at] === 0 && pkt[at + 1] === 0 && pkt[at + 2] === 1) break;
    end = o + 188;
  }
  return file.slice(0, end);
}

/**
 * Does this TS packet start a video frame that begins with parameter sets
 * (H.264 SPS or H.265 VPS/SPS)? Cameras send those right before every
 * keyframe, so this marks a point where decoding can start.
 */
export function startsKeyframe(pkt: Uint8Array, probe: Pick<TsProbe, 'pid' | 'hevc'>): boolean {
  if (pkt[0] !== 0x47 || !(pkt[1] & 0x40) || (((pkt[1] & 0x1f) << 8) | pkt[2]) !== probe.pid) return false;
  const at = payloadOffset(pkt);
  if (at < 0 || at + 9 > pkt.length || pkt[at] !== 0 || pkt[at + 1] !== 0 || pkt[at + 2] !== 1) return false;
  for (let i = at + 9 + pkt[at + 8]; i + 3 < pkt.length; i++) {
    if (pkt[i] !== 0 || pkt[i + 1] !== 0 || pkt[i + 2] !== 1) continue;
    const b = pkt[i + 3];
    if (probe.hevc) {
      const t = (b >> 1) & 0x3f;
      if (t === 32 || t === 33 || (t >= 16 && t <= 21)) return true;
    } else {
      const t = b & 0x1f;
      if (t === 7 || t === 5) return true;
    }
  }
  return false;
}

/** Offset of the first packet in `buf` that starts a keyframe, or -1. */
export function firstKeyframe(buf: Uint8Array, probe: Pick<TsProbe, 'pid' | 'hevc'>): number {
  for (let o = 0; o + 188 <= buf.length; o += 188) {
    if (startsKeyframe(buf.subarray(o, o + 188), probe)) return o;
  }
  return -1;
}

/**
 * Offset of the last packet in `buf` (after the first) that starts a keyframe,
 * or -1. Cutting there keeps every transmuxed segment keyframe-led.
 */
export function lastKeyframe(buf: Uint8Array, probe: Pick<TsProbe, 'pid' | 'hevc'>): number {
  for (let o = buf.length - (buf.length % 188) - 188; o > 0; o -= 188) {
    if (startsKeyframe(buf.subarray(o, o + 188), probe)) return o;
  }
  return -1;
}

/** Offset of the last keyframe at or before `offset` (searching back up to ~16 MB), or 0. */
export async function keyframeBefore(file: Blob, offset: number, probe: TsProbe): Promise<number> {
  let end = Math.floor(offset / 188) * 188 + 188;
  for (let i = 0; i < 4 && end > 0; i++) {
    const start = Math.max(0, end - 188 * 22000); // ~4 MB, whole packets
    const buf = new Uint8Array(await file.slice(start, end).arrayBuffer());
    const o = lastKeyframe(buf, probe);
    if (o >= 0) return start + o;
    if (start === 0) break;
    end = start + 188;
  }
  return 0;
}

/**
 * Offset where the last video frame of the file starts. Cameras often stop
 * mid-frame, so cuts that run to the end of a file stop here instead.
 */
export async function lastFrameStart(file: Blob, pid: number): Promise<number> {
  const end = file.size - (file.size % 188);
  const start = Math.max(0, end - 188 * 11000); // ~2 MB
  const buf = new Uint8Array(await file.slice(start, end).arrayBuffer());
  for (let o = buf.length - 188; o >= 0; o -= 188) {
    if (buf[o] === 0x47 && buf[o + 1] & 0x40 && (((buf[o + 1] & 0x1f) << 8) | buf[o + 2]) === pid) return start + o;
  }
  return end;
}
