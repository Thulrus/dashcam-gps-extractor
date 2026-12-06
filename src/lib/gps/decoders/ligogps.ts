/**
 * LIGOGPSINFO decoder.
 *
 * Used by a large family of white-label dashcams (Redtiger, Rexing, Kenwood,
 * BlueSkySea, Yada, GKU, Vantrue clones, many unbranded "4K" cams...).
 *
 * Ported from ExifTool's Image::ExifTool::LigoGPS (LigoGPS.pm, v1.06) by
 * Phil Harvey, which is free software under the same terms as Perl itself
 * (GPL or Artistic License). See README for attribution.
 */
import { latin1, startsWith, ascii, u32le } from '../bytes';
import type { DecodeContext, GpsPoint } from '../types';

const FORMAT = 'LigoGPS';
const KNOTS_TO_KPH = 1.852;
const RECORD_SIZE = 0x84;
const MAGIC = ascii('LIGOGPSINFO');
const ENCRYPTED = ascii('####');

/** Flags for parseRecord (same meaning as ExifTool). */
const NOT_FUZZED = 0x01;
const SPEED_KPH = 0x02;

// ---------------------------------------------------------------------------
// Fuzzing / scaling

function unfuzz(lat: number, lon: number, scale: number): [number, number] {
  const lat2 = Math.trunc(lat / 10) * 10;
  const lon2 = Math.trunc(lon / 10) * 10;
  return [lat2 + (lon - lon2) * scale, lon2 + (lat - lat2) * scale];
}

/** DDMM.MMMM → decimal degrees. */
function ddmmToDeg(v: number): number {
  const deg = Math.trunc(v / 100);
  return deg + (v - deg * 100) / 60;
}

// ---------------------------------------------------------------------------
// Decryption of "####" records

/** Decrypt a 0x84-byte "####" record. Returns 4-byte counter + text, or null. */
export function decryptRecord(dat: Uint8Array): Uint8Array | null {
  let num = u32le(dat, 4);
  if (num < 4) return null;
  if (num > RECORD_SIZE) num = RECORD_SIZE;
  const input = dat.subarray(8, Math.min(dat.length, 8 + num));
  const out: number[] = [];
  let i = 0;
  const avail = () => input.length - i;
  while (i < input.length) {
    const b = input[i++];
    const steering = b & 0xe0;
    if (steering >= 0xc0) {
      if (avail() < 4) return null;
      out.push(
        (input[i++] | (b & 0x01)) ^ 0x20,
        (input[i++] | (b & 0x02)) ^ 0x20,
        (input[i++] | (b & 0x0c)) ^ 0x20,
        (input[i++] ^ 0x20) | (b & 0x30),
      );
    } else if (steering >= 0x40) {
      if (avail() < 3) return null;
      if (steering === 0x40) {
        out.push(0x20, (input[i++] | (b & 0x01)) ^ 0x20, (input[i++] | (b & 0x06)) ^ 0x20, (input[i++] | (b & 0x18)) ^ 0x20);
      } else if (steering === 0x60) {
        out.push((input[i++] | (b & 0x03)) ^ 0x20, 0x20, (input[i++] | (b & 0x04)) ^ 0x20, (input[i++] | (b & 0x18)) ^ 0x20);
      } else if (steering === 0x80) {
        out.push((input[i++] | (b & 0x03)) ^ 0x20, (input[i++] | (b & 0x0c)) ^ 0x20, 0x20, (input[i++] | (b & 0x10)) ^ 0x20);
      } else {
        out.push((input[i++] | (b & 0x01)) ^ 0x20, (input[i++] | (b & 0x06)) ^ 0x20, (input[i++] | (b & 0x18)) ^ 0x20, 0x20);
      }
    } else if (steering === 0x00) {
      if (avail() < 1) return null;
      out.push(input[i++] | (b & 0x13));
    } else {
      return null;
    }
  }
  return Uint8Array.from(out);
}

// ---------------------------------------------------------------------------
// Substitution-cipher variant (older firmware)

interface CipherState {
  cache: string[];
  next: Map<string, string[]> | null;
  ch1?: string;
  decipher?: Map<string, string>;
}

/** Find the cyclic order of the ten enciphered digits (seconds' units digit). */
function orderCipherDigits(
  ch: string,
  next: Map<string, string[]>,
  order: string[],
  did: Set<string> = new Set(),
): boolean {
  while (next.get(ch)) {
    if (order.length < 10) {
      if (did.has(ch)) break;
    } else {
      return order.length === 10 && ch === order[0];
    }
    order.push(ch);
    did.add(ch);
    const choices = next.get(ch)!;
    if (choices.length === 1) {
      ch = choices[0];
      continue;
    }
    const n = order.length;
    for (const c of choices) {
      if (orderCipherDigits(c, next, order, new Set(did))) return true;
      order.length = n;
    }
    break;
  }
  return false;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Returns false if this record doesn't look enciphered. */
function decipherRecord(ctx: DecodeContext, str: string, flags: number): boolean {
  const m = /^####.{4}([0-_])[0-_]{3}\/[0-_]{2}\/[0-_]{2} ..([0-_])..([0-_]).([0-_]) /s.exec(str);
  if (!m || m[2] !== m[3]) return false;

  let ci = ctx.state.ligoCipher as CipherState | undefined;
  if (!ci) ci = ctx.state.ligoCipher = { cache: [], next: new Map() };
  let decipher = ci.decipher;

  let current: string | undefined = str;
  if (!decipher) {
    ci.cache.push(str);
    const next = ci.next!;
    const [, millennium, colon, , ch2] = m;
    const ch1 = ci.ch1;
    ci.ch1 = ch2;
    if (ch1 === undefined || ch1 === ch2) return true;
    const list = next.get(ch1);
    if (list) {
      if (list.includes(ch2)) return true;
      list.push(ch2);
    } else {
      next.set(ch1, [ch2]);
    }
    if (next.size < 10) return true;
    if (next.size > 10) {
      ci.next = new Map();
      return true;
    }
    const order: string[] = [];
    if (!orderCipherDigits(ch1, next, order)) return true;
    const two = order.indexOf(millennium);
    if (two < 0) {
      ctx.warnings.add('Problem deciphering LIGOGPSINFO');
      return true;
    }
    ci.next = null;
    decipher = new Map([[colon, ':']]);
    for (let d = 0; d < 10; d++) decipher.set(order[(d + two - 2 + 10) % 10], String(d));
    const q = new RegExp(` ([0-_])${escapeRe(colon)}(-?).*? ([0-_])${escapeRe(colon)}(-?)`).exec(str);
    if (q) {
      decipher.set(q[1], q[2] ? 'S' : 'N');
      decipher.set(q[3], q[4] ? 'W' : 'E');
      if (!q[2] && !q[4]) {
        const quad = /^([NS])([EW])$/i.exec(ctx.options.gpsQuadrant ?? '');
        if (quad) {
          decipher.set(q[1], quad[1].toUpperCase());
          decipher.set(q[3], quad[2].toUpperCase());
        } else {
          ctx.warnings.add('Hemisphere unknown for this camera; set the GPS quadrant option (e.g. "NW")');
        }
      }
    }
    for (let c = 0x30; c <= 0x5f; c++) {
      const k = String.fromCharCode(c);
      if (!decipher.has(k)) decipher.set(k, '?');
    }
    ci.decipher = decipher;
    current = ci.cache.shift();
  }

  const table = decipher;
  while (current !== undefined) {
    const pre = current.substring(4, 8);
    const body = current.substring(8).replace(/\0+$/, '').replace(/[0-_]/g, (c) => table.get(c)!);
    parseRecord(ctx, pre + body, flags);
    current = ci.cache.shift();
  }
  return true;
}

// ---------------------------------------------------------------------------
// Parsing decoded text

const GPS_SCALE: Record<number, number> = { 1: 1.524855137, 2: 1.456027985, 3: 1.15368 };

function parseTime(s: string): number {
  const m = /^(\d{4})[/:-](\d{1,2})[/:-](\d{1,2})[ T](\d{1,2}):(\d{1,2}):(\d{1,2}(?:\.\d+)?)/.exec(s);
  if (!m) return NaN;
  const sec = parseFloat(m[6]);
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], Math.floor(sec), Math.round((sec % 1) * 1000));
}

/**
 * Parse a decrypted/deciphered record: 4-byte counter followed by text like
 * "2022/09/19 12:45:24 N:31.285065 W:124.759483 46.93 km/h x:-0.000 y:-0.000 z:-0.000 A:268.5 H:1490.3"
 */
const RECORD_RE = /^.{4}(\S+ \S+)\s+([NS?]):(-?)([.\d]+)\s+([EW?]):(-?)([.\d]+)\s+([.\d]+)/s;

export function parseRecord(ctx: DecodeContext, str: string, flags = 0): GpsPoint | null {
  const m = RECORD_RE.exec(str);
  if (!m) {
    ctx.warnings.add('LIGOGPSINFO format error');
    return null;
  }
  const [, time, latRef, latNeg, latS, lonRef, lonNeg, lonS, spdS] = m;
  let lat = parseFloat(latS);
  let lon = parseFloat(lonS);
  let spdScl = flags & NOT_FUZZED ? (flags & SPEED_KPH ? 1 : KNOTS_TO_KPH) : 1.85407333;
  if (/^\d{3}/.test(latS)) {
    lat = ddmmToDeg(lat);
    lon = ddmmToDeg(lon);
    spdScl = 1;
  }
  if (!(flags & NOT_FUZZED)) {
    [lat, lon] = unfuzz(lat, lon, GPS_SCALE[1]);
  }
  if (lat > 90 || lon > 180 || Number.isNaN(lat) || Number.isNaN(lon)) {
    ctx.warnings.add('LIGOGPSINFO coordinates out of range');
    return null;
  }
  const p: GpsPoint = {
    time: parseTime(time),
    lat: lat * (latNeg || latRef === 'S' ? -1 : 1),
    lon: lon * (lonNeg || lonRef === 'W' ? -1 : 1),
    speed: parseFloat(spdS) * spdScl,
  };
  const a = /\bA:(\S+)/.exec(str);
  if (a) p.heading = parseFloat(a[1]);
  const h = /\bH:(\S+)/.exec(str);
  if (h) p.alt = parseFloat(h[1]);
  const acc = /x:(\S+)\sy:(\S+)\sz:(\S+)/.exec(str);
  if (acc) p.accel = [parseFloat(acc[1]), parseFloat(acc[2]), parseFloat(acc[3])];
  ctx.points.push(p);
  ctx.formats.add(FORMAT);
  return p;
}

// ---------------------------------------------------------------------------
// Entry points

/**
 * Process a block of binary LIGOGPSINFO data.
 * @param data  bytes starting at (or before) "LIGOGPSINFO\0"
 * @param start offset of "LIGOGPSINFO" within data
 * @param noFuzz true if the container is known to hold un-fuzzed coordinates (MPEG-TS streams)
 */
export function processLigoGPS(ctx: DecodeContext, data: Uint8Array, start = 0, noFuzz = false): void {
  let pos = start + 0x14;
  if (pos > data.length) return;
  // header "LIGOGPSINFO\0\0\0\0\x01" or "\x14" means not fuzzed (e.g. BlueSkySea DV688)
  if (data[pos - 8] === 0 && data[pos - 7] === 0 && data[pos - 6] === 0 && (data[pos - 5] === 0x01 || data[pos - 5] === 0x14)) {
    noFuzz = true;
  }
  const flags = noFuzz ? NOT_FUZZED : 0;
  for (; pos + RECORD_SIZE <= data.length; pos += RECORD_SIZE) {
    const dat = data.subarray(pos, pos + RECORD_SIZE);
    if (!startsWith(dat, ENCRYPTED)) {
      const s = latin1(dat);
      // plain-text records (e.g. Redtiger F9 4K); zero-filled blanks are skipped
      if (!/^.{4}\d{4}\/\d{2}\/\d{2} /s.test(s)) continue;
      parseRecord(ctx, s.replace(/\0+$/, ''), NOT_FUZZED | SPEED_KPH);
      continue;
    }
    const ci = ctx.state.ligoCipher as CipherState | undefined;
    if (ci?.decipher && decipherRecord(ctx, latin1(dat), flags)) continue;
    const dec = decryptRecord(dat);
    const text = dec && latin1(dec);
    if (text && RECORD_RE.test(text)) {
      parseRecord(ctx, text, flags);
      continue;
    }
    // Not decryptable (or decrypted to junk, which ExifTool keeps as a format
    // error): try the substitution cipher instead.
    if (!decipherRecord(ctx, latin1(dat), flags) && text) parseRecord(ctx, text, flags);
  }
}

/** Process JSON-format LIGOGPSINFO records (Yada RoadCam, GKU). */
export function processLigoJSON(ctx: DecodeContext, data: Uint8Array): void {
  const text = latin1(data);
  const re = /LIGOGPSINFO (\{.*?\})/gs;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    let info: Record<string, string | number>;
    try {
      info = JSON.parse(m[1]);
    } catch {
      continue;
    }
    if (info.status !== 'A') continue;
    const n = (k: string) => (info[k] === undefined ? NaN : Number(info[k]));
    const time = ['Year', 'Month', 'Day', 'Hour', 'Minute', 'Second'].every((k) => info[k] !== undefined)
      ? Date.UTC(n('Year'), n('Month') - 1, n('Day'), n('Hour'), n('Minute'), n('Second'))
      : NaN;
    let lat = n('Latitude');
    let lon = n('Longitude');
    if (!lat || !lon) continue;
    if (info.NS === 'S') lat = -lat;
    if (info.EW === 'W') lon = -lon;
    const p: GpsPoint = { time, lat, lon };
    if (info.Speed !== undefined) p.speed = n('Speed') * KNOTS_TO_KPH;
    if (info.GsensorX !== undefined) p.accel = [n('GsensorX'), n('GsensorY'), n('GsensorZ')];
    ctx.points.push(p);
    ctx.formats.add(FORMAT + ' (JSON)');
  }
}

export const LIGO_MAGIC = MAGIC;
export const LIGO_JSON_MAGIC = ascii('LIGOGPSINFO {');
