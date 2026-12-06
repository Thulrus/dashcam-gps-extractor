/** QuickTime / MP4 atom walking. */
import { latin1, u32be, type ByteSource } from '../bytes';

export interface Atom {
  type: string;
  /** Offset of the atom header. */
  offset: number;
  /** Offset of the atom payload. */
  dataOffset: number;
  /** Payload size in bytes. */
  dataSize: number;
}

/** Read the atom headers in [start, end). */
export async function listAtoms(src: ByteSource, start = 0, end = src.size): Promise<Atom[]> {
  const atoms: Atom[] = [];
  let pos = start;
  while (pos + 8 <= end) {
    const h = await src.read(pos, 16);
    if (h.length < 8) break;
    let size = u32be(h, 0);
    const type = latin1(h, 4, 8);
    let header = 8;
    if (size === 1) {
      if (h.length < 16) break;
      const hi = u32be(h, 8);
      const lo = u32be(h, 12);
      size = hi * 2 ** 32 + lo;
      header = 16;
    } else if (size === 0) {
      size = end - pos;
    }
    if (size < header || pos + size > end + 8 /* tolerate small overrun at EOF */) break;
    atoms.push({ type, offset: pos, dataOffset: pos + header, dataSize: Math.min(size, end - pos) - header });
    pos += size;
  }
  return atoms;
}

/** True if the head looks like an ISO-BMFF / QuickTime file. */
export function looksLikeMp4(head: Uint8Array): boolean {
  if (head.length < 12) return false;
  const t = latin1(head, 4, 8);
  return ['ftyp', 'moov', 'mdat', 'free', 'skip', 'wide', 'pnot', 'uuid'].includes(t);
}

export const CONTAINER_ATOMS = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl', 'udta', 'edts', 'dinf']);
