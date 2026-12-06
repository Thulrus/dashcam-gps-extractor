/**
 * Builders for synthetic test videos. Everything here is generated from
 * made-up coordinates, so no real footage is ever needed in the repo.
 */

export const enc = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff);

export function cat(...parts: (Uint8Array | number[])[]): Uint8Array {
  const arrs = parts.map((p) => (p instanceof Uint8Array ? p : Uint8Array.from(p)));
  const out = new Uint8Array(arrs.reduce((n, a) => n + a.length, 0));
  let o = 0;
  for (const a of arrs) {
    out.set(a, o);
    o += a.length;
  }
  return out;
}

export const be32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
export const le32 = (n: number) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];
export const be16 = (n: number) => [(n >>> 8) & 255, n & 255];

export function pad(b: Uint8Array, size: number, fill = 0): Uint8Array {
  const out = new Uint8Array(size).fill(fill);
  out.set(b.subarray(0, size));
  return out;
}

// ---------------------------------------------------------------------------
// Truth data

export interface TruthPoint {
  time: number; // ms UTC
  lat: number;
  lon: number;
  speed: number; // km/h
  heading: number;
  alt: number;
}

/** A short straight drive starting at the given place, one fix per second. */
export function drive(lat: number, lon: number, n = 20, start = Date.UTC(2024, 0, 2, 3, 4, 5)): TruthPoint[] {
  return Array.from({ length: n }, (_, i) => ({
    time: start + i * 1000,
    lat: +(lat + i * 0.00021).toFixed(6),
    lon: +(lon + i * 0.00034).toFixed(6),
    speed: +(40 + i * 1.5).toFixed(1),
    heading: +(45 + i).toFixed(1),
    alt: +(100 + i * 0.5).toFixed(1),
  }));
}

export const PLACES = {
  'north-west (Seattle)': [47.6062, -122.3321],
  'north-east (Paris)': [48.8566, 2.3522],
  'south-east (Sydney)': [-33.8688, 151.2093],
  'south-west (Buenos Aires)': [-34.6037, -58.3816],
} as const;

// ---------------------------------------------------------------------------
// LigoGPS records

const z2 = (n: number) => String(n).padStart(2, '0');
export function ligoTime(ms: number) {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}/${z2(d.getUTCMonth() + 1)}/${z2(d.getUTCDate())} ${z2(d.getUTCHours())}:${z2(d.getUTCMinutes())}:${z2(d.getUTCSeconds())}`;
}

const KNOTS = 1.852;
const FUZZ_SCALE = 1.524855137;

/** Inverse of ExifTool's UnfuzzLigoGPS (on absolute values). */
export function fuzz(lat: number, lon: number): [number, number] {
  const lat2 = Math.trunc(lat / 10) * 10;
  const lon2 = Math.trunc(lon / 10) * 10;
  return [lat2 + (lon - lon2) / FUZZ_SCALE, lon2 + (lat - lat2) / FUZZ_SCALE];
}

export interface LigoTextOpts {
  fuzzed?: boolean;
  /** speed unit written in the record ('knots' for encrypted records, 'kph' for plaintext) */
  speedUnit?: 'knots' | 'kph' | 'fuzzknots';
}

export function ligoText(p: TruthPoint, o: LigoTextOpts = {}): string {
  let lat = Math.abs(p.lat);
  let lon = Math.abs(p.lon);
  if (o.fuzzed) [lat, lon] = fuzz(lat, lon);
  const spd =
    o.speedUnit === 'kph' ? p.speed : o.speedUnit === 'fuzzknots' ? p.speed / 1.85407333 : p.speed / KNOTS;
  return (
    `${ligoTime(p.time)} ${p.lat < 0 ? 'S' : 'N'}:${lat.toFixed(6)} ${p.lon < 0 ? 'W' : 'E'}:${lon.toFixed(6)} ` +
    `${spd.toFixed(4)} km/h x:0.01 y:-0.03 z:0.98 A:${p.heading.toFixed(1)} H:${p.alt.toFixed(1)}`
  );
}

/**
 * Encrypt plaintext with the LigoGPS scheme. Uses the 4-in-5 "0xc0" steering
 * mode where possible and the 1-in-2 "0x00" mode for leftovers.
 */
export function ligoEncrypt(plain: Uint8Array): Uint8Array {
  const out: number[] = [];
  let i = 0;
  for (; i + 4 <= plain.length; i += 4) {
    const g = plain.subarray(i, i + 4);
    // a group containing a space can be sent as 3 bytes: steering 0x40/0x60/0x80/0xa0
    const sp = g.indexOf(0x20);
    if (sp >= 0) {
      out.push(0x40 + sp * 0x20, ...[...g].filter((_, k) => k !== sp).map((c) => c ^ 0x20));
    } else {
      out.push(0xc0, g[0] ^ 0x20, g[1] ^ 0x20, g[2] ^ 0x20, g[3] ^ 0x20);
    }
  }
  for (; i < plain.length; i++) out.push(0x00, plain[i]);
  return Uint8Array.from(out);
}

/** 0x84-byte encrypted record: "####" + length + encrypted(counter + text). */
export function ligoEncryptedRecord(counter: number, text: string): Uint8Array {
  const body = ligoEncrypt(cat(le32(counter), enc(text)));
  if (body.length > 0x84 - 8) throw new Error(`record too long (${body.length})`);
  return pad(cat(enc('####'), le32(body.length), body), 0x84);
}

/** 0x84-byte plaintext record (Redtiger F9 style). */
export function ligoPlainRecord(counter: number, text: string): Uint8Array {
  return pad(cat(le32(counter), enc(text)), 0x84);
}

/** "LIGOGPSINFO\0" header + 8 bytes + records. headerFlag 0x01/0x14 = not fuzzed. */
export function ligoBlock(records: Uint8Array[], headerFlag = 0x05): Uint8Array {
  return cat(enc('LIGOGPSINFO\0'), [0, 0, 0, headerFlag], le32(records.length), ...records);
}

/**
 * Substitution-cipher variant: only chars 0x30-0x5f are enciphered, using a
 * fixed (but arbitrary) permutation.
 */
export function makeCipher(seed = 7): Map<string, string> {
  const chars = Array.from({ length: 0x30 }, (_, i) => String.fromCharCode(0x30 + i));
  const shuffled = [...chars];
  let s = seed;
  for (let i = shuffled.length - 1; i > 0; i--) {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    const j = s % (i + 1);
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  return new Map(chars.map((c, i) => [c, shuffled[i]]));
}

export function ligoCipherRecord(counter: number, text: string, cipher: Map<string, string>): Uint8Array {
  const body = text.replace(/[0-_]/g, (c) => cipher.get(c)!);
  return pad(cat(enc('####'), le32(counter), enc(body)), 0x84);
}

// ---------------------------------------------------------------------------
// MPEG-TS

function crc32mpeg(b: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of b) {
    crc ^= byte << 24;
    for (let k = 0; k < 8; k++) crc = crc & 0x80000000 ? (crc << 1) ^ 0x04c11db7 : crc << 1;
  }
  return crc >>> 0;
}

export function psiPacket(pid: number, section: Uint8Array, cc: number): Uint8Array {
  const withCrc = cat(section, be32(crc32mpeg(section)));
  return pad(cat([0x47, 0x40 | (pid >> 8), pid & 255, 0x10 | (cc & 15), 0x00], withCrc), 188, 0xff);
}

export function patSection(pmtPid: number) {
  const body = [0x00, 0x01, 0xc1, 0x00, 0x00, ...be16(1), ...be16(0xe000 | pmtPid)];
  return cat([0x00, ...be16(0xb000 | (body.length + 4))], body);
}

export function pmtSection(streams: [type: number, pid: number][]) {
  const es = streams.flatMap(([t, p]) => [t, ...be16(0xe000 | p), 0xf0, 0x00]);
  const body = [0x00, 0x01, 0xc1, 0x00, 0x00, ...be16(0xe000 | streams[0][1]), 0xf0, 0x00, ...es];
  return cat([0x02, ...be16(0xb000 | (body.length + 4))], body);
}

/** Split a PES into 188-byte packets, stuffing the last one. */
export function packetize(pid: number, pes: Uint8Array, ccStart = 0): Uint8Array[] {
  const out: Uint8Array[] = [];
  let cc = ccStart;
  for (let o = 0; o < pes.length; o += 184) {
    const chunk = pes.subarray(o, o + 184);
    const pusi = o === 0 ? 0x40 : 0;
    const hdr = [0x47, pusi | (pid >> 8), pid & 255];
    if (chunk.length === 184) {
      out.push(cat(hdr, [0x10 | (cc++ & 15)], chunk));
    } else {
      const afLen = 183 - chunk.length;
      const af = afLen === 0 ? [0] : [afLen, 0x00, ...new Array(afLen - 1).fill(0xff)];
      out.push(cat(hdr, [0x30 | (cc++ & 15)], af, chunk));
    }
  }
  return out;
}

/** PES with private_stream_2 (0xBF), as used by LigoGPS dashcams. */
export function privatePes(payload: Uint8Array): Uint8Array {
  return cat([0, 0, 1, 0xbf], be16(payload.length), payload);
}

/** Fake H.264 PES so the video PID has something in it. */
function videoPes(i: number): Uint8Array {
  const es = new Uint8Array(500).fill(i & 0xff);
  return cat([0, 0, 1, 0xe0, 0, 0, 0x80, 0x00, 0x00], es);
}

/**
 * Build a TS file: one GPS PES (from `gpsPayloads`) interleaved between
 * fake video PES packets. packetSize 192 adds a 4-byte timecode (.m2ts).
 */
export function buildTs(gpsPayloads: Uint8Array[], packetSize: 188 | 192 = 188): Uint8Array {
  const VIDEO = 0x1011;
  const GPS = 0x300;
  const PMT = 0x100;
  const packets: Uint8Array[] = [
    psiPacket(0, patSection(PMT), 0),
    psiPacket(PMT, pmtSection([[0x1b, VIDEO], [0x06, GPS]]), 0),
  ];
  let vcc = 0;
  let gcc = 0;
  gpsPayloads.forEach((p, i) => {
    const v = packetize(VIDEO, videoPes(i), vcc);
    vcc += v.length;
    packets.push(...v);
    const g = packetize(GPS, privatePes(p), gcc);
    gcc += g.length;
    packets.push(...g);
  });
  // some video after the GPS so even a GPS-less file is a valid stream
  for (let i = 0; i < 4; i++) {
    const v = packetize(VIDEO, videoPes(i), vcc);
    vcc += v.length;
    packets.push(...v);
  }
  if (packetSize === 192) return cat(...packets.map((p, i) => cat(be32(i * 1000), p)));
  return cat(...packets);
}

// ---------------------------------------------------------------------------
// MP4

export function atom(type: string, ...payload: Uint8Array[]): Uint8Array {
  const body = cat(...payload);
  return cat(be32(body.length + 8), enc(type), body);
}

export function buildMp4(...extraTopLevel: Uint8Array[]): Uint8Array {
  const ftyp = atom('ftyp', enc('isom'), Uint8Array.from(be32(0x200)), enc('isomiso2mp41'));
  const mvhd = atom('mvhd', new Uint8Array(100));
  return cat(ftyp, atom('moov', mvhd), ...extraTopLevel, atom('mdat', new Uint8Array(1024)));
}

// ---------------------------------------------------------------------------
// Timed MPEG-TS: H.264-looking frames with PTS, for video timing/cut tests

/** 33-bit PTS in PES header form (marker '0010'). */
export function ptsBytes(pts: number): number[] {
  return [
    0x21 | (Math.floor(pts / 2 ** 29) & 0x0e),
    Math.floor(pts / 2 ** 22) & 0xff,
    (Math.floor(pts / 2 ** 14) & 0xfe) | 1,
    Math.floor(pts / 2 ** 7) & 0xff,
    ((pts * 2) & 0xfe) | 1,
  ];
}

export interface TimedTsOpts {
  frames: number;
  fps?: number;
  /** keyframe every n frames */
  gop?: number;
  /** first PTS (90 kHz) */
  pts0?: number;
  /** bytes of slice data per frame (keyframes get 3x) */
  frameSize?: number;
  /** GPS payload to put after frame i */
  gps?: (i: number) => Uint8Array | undefined;
  /** H.265 NAL headers instead of H.264 */
  hevc?: boolean;
}

/** A TS file whose layout is known exactly: PAT, PMT, then one PES per frame. */
export function buildTimedTs(o: TimedTsOpts): Uint8Array {
  const { frames, fps = 25, gop = 10, pts0 = 900_000, frameSize = 1500, gps, hevc = false } = o;
  const VIDEO = 0x1011;
  const GPS = 0x300;
  const PMT = 0x100;
  const packets: Uint8Array[] = [
    psiPacket(0, patSection(PMT), 0),
    psiPacket(PMT, pmtSection([[hevc ? 0x24 : 0x1b, VIDEO], [0x06, GPS]]), 0),
  ];
  const sc = [0, 0, 0, 1];
  const nal = hevc
    ? { aud: [0x46, 0x01, 0x50], ps: [0x40, 0x01, 0x0c, 0x42, 0x01, 0x01], key: [0x26, 0x01, 0xaf], slice: [0x02, 0x01, 0xd0] }
    : { aud: [0x09, 0xf0], ps: [0x67, 0x64, 0x00, 0x33, 0x68, 0xee], key: [0x65, 0x88, 0x84], slice: [0x41, 0x9a, 0x02] };
  let vcc = 0;
  let gcc = 0;
  for (let i = 0; i < frames; i++) {
    const key = i % gop === 0;
    const body = new Uint8Array(key ? frameSize * 3 : frameSize).fill(0x5a);
    const es = key ? cat(sc, nal.aud, sc, nal.ps, sc, nal.key, body) : cat(sc, nal.aud, sc, nal.slice, body);
    const pts = pts0 + Math.round((i * 90000) / fps);
    const pes = cat([0, 0, 1, 0xe0, 0, 0, 0x80, 0x80, 5, ...ptsBytes(pts)], es);
    const v = packetize(VIDEO, pes, vcc);
    vcc += v.length;
    packets.push(...v);
    const g = gps?.(i);
    if (g) {
      const p = packetize(GPS, privatePes(g), gcc);
      gcc += p.length;
      packets.push(...p);
    }
  }
  return cat(...packets);
}
