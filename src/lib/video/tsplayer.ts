/**
 * Plays an MPEG-TS file (which browsers can't play natively) in a <video>
 * element by transmuxing it to fragmented MP4 on the fly with mux.js and
 * feeding it through Media Source Extensions.
 *
 * Only a window around the playhead is buffered, so 4K files of any size work.
 * Video time 0 = the file's first video PTS.
 */
import muxjs from 'mux.js';
import { firstKeyframe, headerPackets, keyframeBefore, lastKeyframe, offsetForTime, probeVideo, type TsProbe } from './tsutil';

const CHUNK = 2 << 20; // bytes read per step (~1 s of 4K dashcam video)
const AHEAD = 12; // seconds to keep buffered ahead of the playhead
const BEHIND = 8; // seconds to keep behind it
const PREROLL = 2.5; // first guess: seconds before a seek target where a keyframe should be

type MediaSourceCtor = { new (): MediaSource; isTypeSupported(type: string): boolean };
/** iPhone Safari only has ManagedMediaSource (iOS 17.1+). */
const MS: MediaSourceCtor | undefined =
  (globalThis as { MediaSource?: MediaSourceCtor }).MediaSource ??
  (globalThis as { ManagedMediaSource?: MediaSourceCtor }).ManagedMediaSource;

function createMediaSource(): MediaSource {
  if (!MS) throw new Error("This browser can't play dashcam .ts files.");
  return new MS();
}

/** Whether this browser can play .ts files here at all. */
export const canPlayTs = !!MS;

export class TsPlayer {
  private ms: MediaSource = createMediaSource();
  private sb: SourceBuffer | null = null;
  private url: string;
  private transmuxer: InstanceType<typeof muxjs.mp4.Transmuxer> | null = null;
  private queue: Uint8Array[] = [];
  private pos = 0; // next byte to read
  private generation = 0; // bumps on seek to cancel in-flight reads
  private reading = false;
  private needInit = true;
  private destroyed = false;
  private started = false; // load() has probed the file
  private target = 0; // where to start once load() finishes (seeks can arrive meanwhile)
  private seekTime = 0; // the time the current read position was chosen for
  private header: Uint8Array | null = null; // PAT/PMT packets from the start of the file
  private aligned = false; // the current transmuxer has been fed from a keyframe
  private pts0 = 0;
  private probe: TsProbe | undefined;
  private ready: Promise<void>;
  onError?: (msg: string) => void;

  constructor(
    private video: HTMLVideoElement,
    private file: File,
    /** Video duration in seconds (from the GPS scan), used to map time → bytes. */
    private duration: number,
  ) {
    this.url = URL.createObjectURL(this.ms);
    video.disableRemotePlayback = true; // required for ManagedMediaSource
    video.src = this.url;
    this.ready = new Promise((resolve) => this.ms.addEventListener('sourceopen', () => resolve(), { once: true }));
    video.addEventListener('timeupdate', this.pump);
    video.addEventListener('seeking', this.onSeeking);
  }

  /** Start loading at `t` seconds into the file. */
  async load(t: number) {
    this.target = t;
    await this.ready;
    this.probe = await probeVideo(this.file);
    this.pts0 = this.probe?.pts ?? 0;
    this.header = new Uint8Array(await (await headerPackets(this.file)).arrayBuffer());
    if (this.destroyed) return;
    this.ms.duration = this.duration;
    this.started = true;
    this.restartAt(this.target);
    this.video.currentTime = this.target;
  }

  /** Jump to `t` seconds into the file, even while load() is still probing it. */
  seek(t: number) {
    if (this.started) this.video.currentTime = t;
    else this.target = t;
  }

  destroy() {
    this.destroyed = true;
    this.generation++;
    this.video.removeEventListener('timeupdate', this.pump);
    this.video.removeEventListener('seeking', this.onSeeking);
    this.video.removeAttribute('src');
    this.video.load();
    URL.revokeObjectURL(this.url);
  }

  private onSeeking = () => {
    const t = this.video.currentTime;
    if (!this.isBuffered(t)) this.restartAt(t);
    else this.pump();
  };

  private isBuffered(t: number) {
    const b = this.sb?.buffered ?? this.video.buffered;
    for (let i = 0; i < b.length; i++) if (t >= b.start(i) - 0.05 && t <= b.end(i)) return true;
    return false;
  }

  /** Throw away the buffer and start reading from just before t. */
  private restartAt(t: number) {
    this.generation++;
    this.queue = [];
    this.seekTime = t;
    const est = Math.max(0, ((t - PREROLL) / Math.max(1, this.duration)) * this.file.size);
    this.pos = Math.floor(est / 188) * 188;
    this.aligned = this.pos === 0;
    this.newTransmuxer();
    if (this.sb && !this.sb.updating && this.sb.buffered.length) {
      try {
        this.sb.remove(0, Infinity);
      } catch {
        /* ignore */
      }
    }
    this.pump();
  }

  private newTransmuxer() {
    const tm = new muxjs.mp4.Transmuxer({ keepOriginalTimestamps: true, remux: true });
    tm.on('data', (seg: { initSegment: Uint8Array; data: Uint8Array }) => {
      if (this.needInit || !this.sb) {
        this.ensureSourceBuffer(seg.initSegment);
        this.needInit = false;
        this.queue.push(seg.initSegment);
      }
      this.queue.push(new Uint8Array(seg.data));
      this.flushQueue();
    });
    this.transmuxer = tm;
    this.needInit = true;
  }

  private ensureSourceBuffer(init: Uint8Array) {
    if (this.sb) return;
    const codecs = muxjs.mp4.probe
      .tracks(init)
      .map((t: { codec: string }) => t.codec)
      .join(',');
    const type = `video/mp4; codecs="${codecs}"`;
    if (!MS!.isTypeSupported(type)) {
      this.onError?.(`This browser can't play this video format (${codecs}).`);
      return;
    }
    this.sb = this.ms.addSourceBuffer(type);
    this.sb.mode = 'segments';
    this.sb.timestampOffset = -this.pts0 / 90000;
    this.sb.addEventListener('updateend', () => {
      this.flushQueue();
      this.pump();
    });
  }

  private flushQueue() {
    const sb = this.sb;
    if (!sb || sb.updating || !this.queue.length || this.ms.readyState === 'closed') return;
    try {
      sb.appendBuffer(this.queue.shift()! as BufferSource);
    } catch (e) {
      if ((e as DOMException).name === 'QuotaExceededError') {
        this.evict(true);
      } else {
        this.onError?.(String(e));
      }
    }
  }

  private evict(force = false) {
    const sb = this.sb;
    if (!sb || sb.updating || !sb.buffered.length) return;
    const t = this.video.currentTime;
    const start = sb.buffered.start(0);
    const cut = t - (force ? 1 : BEHIND);
    if (cut > start + 1) sb.remove(start, cut);
  }

  private bufferedAhead() {
    const b = this.sb?.buffered;
    if (!b) return 0;
    const t = this.video.currentTime;
    for (let i = 0; i < b.length; i++) if (t >= b.start(i) - 0.5 && t <= b.end(i)) return b.end(i) - t;
    return 0;
  }

  private pump = () => {
    if (this.destroyed || this.reading || !this.started) return;
    if (this.queue.length) return; // wait for appends
    if (this.pos >= this.file.size) {
      if (this.sb && !this.sb.updating && this.ms.readyState === 'open' && !this.queue.length) {
        try {
          this.ms.endOfStream();
        } catch {
          /* already ended */
        }
      }
      return;
    }
    if (this.sb && this.bufferedAhead() > AHEAD) {
      this.evict();
      return;
    }
    void this.readNext();
  };

  private async readNext() {
    this.reading = true;
    const gen = this.generation;
    const size = this.file.size;
    const probe = this.probe;
    const stale = () => gen !== this.generation || this.destroyed;
    // After a seek, start at the last keyframe before the target. Keyframes can
    // be several seconds apart, so find it rather than guess.
    if (!this.aligned && probe && this.seekTime > 0) {
      const at = await offsetForTime(this.file, this.seekTime, this.duration, probe);
      const k = await keyframeBefore(this.file, at, probe);
      if (!stale()) this.pos = k;
    }
    let start = this.pos;
    let end = Math.min(size, start + CHUNK);
    let buf = new Uint8Array(await this.file.slice(start, end).arrayBuffer());
    const extend = async () => {
      const more = new Uint8Array(await this.file.slice(end, Math.min(size, end + CHUNK)).arrayBuffer());
      const joined = new Uint8Array(buf.length + more.length);
      joined.set(buf);
      joined.set(more, buf.length);
      buf = joined;
      end += more.length;
    };
    // After a seek, start on a keyframe: mux.js needs the parameter sets
    // (SPS/PPS) from it to describe the video to the browser.
    let lead: Uint8Array | null = null;
    if (!this.aligned && probe) {
      let k = firstKeyframe(buf, probe);
      while (k < 0 && end < size && buf.length < CHUNK * 6 && !stale()) {
        await extend();
        k = firstKeyframe(buf, probe);
      }
      if (k > 0) {
        buf = buf.subarray(k);
        start += k;
      }
      lead = this.header;
    }
    // Every flush ends a segment, and mux.js mangles segments that don't
    // start on a keyframe (it re-sends the previous GOP, which overlaps what's
    // buffered and stalls the decoder). So cut just before the last keyframe;
    // if this chunk has none, read further.
    let cut = probe ? lastKeyframe(buf, probe) : -1;
    while (cut < 0 && end < size && buf.length < CHUNK * 6 && !stale()) {
      await extend();
      cut = probe ? lastKeyframe(buf, probe) : -1;
    }
    this.reading = false;
    if (stale()) {
      this.pump();
      return;
    }
    if (end >= size || cut < 0) cut = buf.length - (buf.length % 188); // the rest of the file, or best effort
    // the last read takes everything, including a partial packet at the very end
    this.pos = end >= size ? size : start + cut;
    this.aligned = true;
    if (cut > 0) {
      if (lead?.length) this.transmuxer!.push(lead);
      this.transmuxer!.push(buf.subarray(0, cut));
      this.transmuxer!.flush();
    }
    if (!this.queue.length) this.pump(); // nothing produced yet
  }
}
