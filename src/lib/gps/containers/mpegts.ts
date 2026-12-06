/**
 * Minimal streaming MPEG transport stream demuxer (.ts / .m2ts / .mts).
 *
 * Only reassembles PES payloads of streams that might carry metadata; audio
 * and video packets are skipped without copying, which keeps a full scan of a
 * multi-GB file fast.
 */
import { concat, u16be, type ByteSource } from '../bytes';

/** Stream types we never need to look inside. */
const AV_STREAM_TYPES = new Set([
  0x01, 0x02, // MPEG-1/2 video
  0x03, 0x04, // MPEG audio
  0x0f, 0x11, // AAC
  0x10, // MPEG-4 visual
  0x1b, // H.264
  0x24, // HEVC
  0x81, 0x84, 0x87, // AC-3 / E-AC-3
  0x80, 0x82, 0x83, 0x85, 0x86, 0xa1, 0xa2, // Blu-ray LPCM/DTS/etc.
  0xea, // VC-1
]);

/** PES stream ids that have no optional header. */
const NO_SYNTAX = new Set([0xbc, 0xbe, 0xbf, 0xf0, 0xf1, 0xf2, 0xf8, 0xff]);

/** Don't buffer more than this per PID (guards against unknown bulk streams). */
const MAX_PES = 4 << 20;
const CHUNK = 8 << 20;

export interface PesPayload {
  pid: number;
  streamType: number | undefined;
  streamId: number;
  data: Uint8Array;
  /** Seconds into the video (from video PTS) when this PES started, if known. */
  videoTime?: number;
}

export interface TsInfo {
  /** First and last video PTS (90 kHz), if a video stream was found. */
  firstVideoPts?: number;
  lastVideoPts?: number;
  /** Video duration in seconds (last - first PTS, plus one frame). */
  duration?: number;
}

const VIDEO_TYPES = new Set([0x01, 0x02, 0x10, 0x1b, 0x24, 0xea]);

/** Read a 33-bit PTS from a PES header at `pos` (start code), or undefined. */
export function readPts(b: Uint8Array, pos: number): number | undefined {
  if (pos + 14 > b.length || b[pos] !== 0 || b[pos + 1] !== 0 || b[pos + 2] !== 1) return undefined;
  if ((b[pos + 6] & 0xc0) !== 0x80 || !(b[pos + 7] & 0x80)) return undefined;
  const p = pos + 9;
  return (
    ((b[p] >> 1) & 0x07) * 2 ** 30 +
    (b[p + 1] << 22) +
    ((b[p + 2] >> 1) << 15) +
    (b[p + 3] << 7) +
    (b[p + 4] >> 1)
  );
}

/** Payload start offset of a 188-byte packet, or -1 if it carries no payload. */
export function payloadOffset(pkt: Uint8Array): number {
  const afc = (pkt[3] >> 4) & 3;
  if (!(afc & 1)) return -1;
  const pos = afc & 2 ? 5 + pkt[4] : 4;
  return pos < 188 ? pos : -1;
}

/** Detect packet size from sync bytes. Returns 0 if not a transport stream. */
export function detectPacketSize(head: Uint8Array): 0 | 188 | 192 | 204 {
  for (const [size, off] of [[188, 0], [192, 4], [204, 0]] as const) {
    let ok = head.length >= off + size * 4;
    for (let k = 0; ok && k < 4; k++) if (head[off + k * size] !== 0x47) ok = false;
    if (ok) return size;
  }
  return 0;
}

interface PidBuffer {
  parts: Uint8Array[];
  length: number;
  streamId: number;
  videoTime?: number;
}

/**
 * Walk all packets and call `onPes` for every completed PES payload on a
 * non-audio/video PID.
 */
export async function demuxTs(
  src: ByteSource,
  packetSize: 188 | 192 | 204,
  onPes: (p: PesPayload) => void,
  progress?: (fraction: number) => void,
  signal?: AbortSignal,
): Promise<TsInfo> {
  const info: TsInfo = {};
  let lastPts: number | undefined;
  let videoPid = -1;
  const prefix = packetSize === 192 ? 4 : 0;
  const pmtPids = new Set<number>();
  const streamTypes = new Map<number, number>();
  const buffers = new Map<number, PidBuffer>();

  const flush = (pid: number) => {
    const b = buffers.get(pid);
    buffers.delete(pid);
    if (!b || b.length === 0) return;
    const data = b.parts.length === 1 ? b.parts[0] : b.parts.reduce(concat);
    onPes({ pid, streamType: streamTypes.get(pid), streamId: b.streamId, data, videoTime: b.videoTime });
  };

  const parsePsi = (pkt: Uint8Array, pos: number, pid: number) => {
    // pointer field then section(s); we only handle a section within one packet,
    // which is always the case for PAT/PMT in dashcam files.
    pos += 1 + pkt[pos];
    if (pos + 8 > pkt.length) return;
    const tableId = pkt[pos];
    const sectionLen = u16be(pkt, pos + 1) & 0x0fff;
    const end = Math.min(pkt.length, pos + 3 + sectionLen - 4);
    if (tableId === 0x00) {
      for (let p = pos + 8; p + 4 <= end; p += 4) {
        const prog = u16be(pkt, p);
        const ppid = u16be(pkt, p + 2) & 0x1fff;
        if (prog !== 0) pmtPids.add(ppid);
      }
    } else if (tableId === 0x02) {
      const progInfoLen = u16be(pkt, pos + 10) & 0x0fff;
      for (let p = pos + 12 + progInfoLen; p + 5 <= end; ) {
        const type = pkt[p];
        const epid = u16be(pkt, p + 1) & 0x1fff;
        const esInfo = u16be(pkt, p + 3) & 0x0fff;
        streamTypes.set(epid, type);
        p += 5 + esInfo;
      }
    }
    void pid;
  };

  const handlePacket = (pkt: Uint8Array) => {
    if (pkt[0] !== 0x47) return;
    const pusi = (pkt[1] & 0x40) !== 0;
    const pid = ((pkt[1] & 0x1f) << 8) | pkt[2];
    if (pid === 0x1fff) return;
    const type = streamTypes.get(pid);
    if (type !== undefined && AV_STREAM_TYPES.has(type)) {
      // track video timestamps (cheap: only packets that start a PES)
      if (pusi && VIDEO_TYPES.has(type) && (videoPid === -1 || videoPid === pid)) {
        const at = payloadOffset(pkt);
        const pts = at < 0 ? undefined : readPts(pkt, at);
        if (pts !== undefined) {
          videoPid = pid;
          info.firstVideoPts ??= pts;
          lastPts = pts;
          // PTS is presentation order; keep the max for duration
          if (info.lastVideoPts === undefined || pts > info.lastVideoPts) info.lastVideoPts = pts;
        }
      }
      return;
    }
    const afc = (pkt[3] >> 4) & 3;
    if (!(afc & 1)) return;
    let pos = 4;
    if (afc & 2) pos += 1 + pkt[4];
    if (pos >= pkt.length) return;

    if (pid === 0 || pmtPids.has(pid)) {
      if (pusi) parsePsi(pkt, pos, pid);
      return;
    }
    if (pusi) {
      flush(pid);
      if (pos + 6 > pkt.length) return;
      if (pkt[pos] !== 0 || pkt[pos + 1] !== 0 || pkt[pos + 2] !== 1) return;
      const streamId = pkt[pos + 3];
      pos += 6;
      if (!NO_SYNTAX.has(streamId)) {
        if (pos + 3 > pkt.length || (pkt[pos] & 0xc0) !== 0x80) return;
        pos += 3 + pkt[pos + 2];
        if (pos > pkt.length) return;
      }
      const chunk = pkt.slice(pos);
      const videoTime =
        lastPts !== undefined && info.firstVideoPts !== undefined ? (lastPts - info.firstVideoPts) / 90000 : undefined;
      buffers.set(pid, { parts: [chunk], length: chunk.length, streamId, videoTime });
    } else {
      const b = buffers.get(pid);
      if (!b) return;
      if (b.length > MAX_PES) {
        buffers.delete(pid);
        return;
      }
      const chunk = pkt.slice(pos);
      b.parts.push(chunk);
      b.length += chunk.length;
    }
  };

  let carry = new Uint8Array(0);
  for (let offset = 0; offset < src.size; offset += CHUNK) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    let buf = await src.read(offset, CHUNK);
    if (carry.length) buf = concat(carry, buf);
    let p = 0;
    for (; p + packetSize <= buf.length; p += packetSize) {
      let pkt = buf.subarray(p + prefix, p + prefix + 188);
      if (pkt[0] !== 0x47) {
        // lost sync: search for the next sync byte that repeats a packet later
        let q = p + 1;
        while (q + packetSize * 2 <= buf.length && !(buf[q + prefix] === 0x47 && buf[q + prefix + packetSize] === 0x47)) q++;
        if (q + packetSize * 2 > buf.length) break;
        p = q;
        pkt = buf.subarray(p + prefix, p + prefix + 188);
      }
      handlePacket(pkt);
    }
    carry = buf.slice(p);
    progress?.(Math.min(1, (offset + CHUNK) / src.size));
  }
  for (const pid of [...buffers.keys()]) flush(pid);
  if (info.firstVideoPts !== undefined && info.lastVideoPts !== undefined) {
    info.duration = (info.lastVideoPts - info.firstVideoPts) / 90000 + 1 / 30;
  }
  return info;
}
