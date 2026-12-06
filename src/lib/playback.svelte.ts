/** Replays the active trip over time. */
import { app } from './state.svelte';
import { PLAYBACK_GAP_MS, nearestByTime, sampleAt, type Sample, type Trip } from './trips';

export const RATES = [1, 5, 10, 30, 60, 120] as const;
/** Speeds offered while video is shown (browsers can't decode 4K much faster). */
export const VIDEO_RATES = [0.5, 1, 2, 4, 8] as const;
const RATE_KEY = 'dgps.rate';
const VIDEO_RATE_KEY = 'dgps.videoRate';
const FOLLOW_KEY = 'dgps.follow';
const VIDEO_KEY = 'dgps.video';

/**
 * Something that can drive the clock, i.e. the video panel.
 * - 'playing': video is playing and its position is the truth
 * - 'loading': a clip covers this moment but isn't ready; hold the clock
 * - 'idle':    no video here; the GPS timer runs
 */
export interface ClockDriver {
  state(): 'playing' | 'loading' | 'idle';
  /** Current time according to the video (ms UTC). */
  time(): number;
  play(): void;
  pause(): void;
}

class Playback {
  /** Current playhead (ms UTC), or null before the user starts exploring. */
  time = $state<number | null>(null);
  playing = $state(false);
  private mapRate = $state<number>(Number(localStorage.getItem(RATE_KEY)) || 30);
  private vidRate = $state<number>(Number(localStorage.getItem(VIDEO_RATE_KEY)) || 1);
  /** Video panel open. */
  video = $state(localStorage.getItem(VIDEO_KEY) !== 'false');
  driver = $state.raw<ClockDriver | null>(null);
  /** Keep the map centred on the vehicle. */
  follow = $state(localStorage.getItem(FOLLOW_KEY) !== 'false');

  private raf = 0;
  private last = 0;
  private tripId: number | null = null;

  get trip(): Trip | undefined {
    return app.activeTrip;
  }

  /** Interpolated position at the playhead. */
  get sample(): Sample | null {
    const trip = this.trip;
    if (!trip || this.time === null) return null;
    return sampleAt(trip, this.time);
  }

  /** Fraction of the trip (by time) that has been played. */
  get fraction(): number {
    const trip = this.trip;
    if (!trip || this.time === null) return 0;
    return trip.end > trip.start ? (this.time - trip.start) / (trip.end - trip.start) : 1;
  }

  /** Playback speed: separate settings for map-only and video replay. */
  get rate(): number {
    return this.video && this.driver ? this.vidRate : this.mapRate;
  }
  get rates(): readonly number[] {
    return this.video && this.driver ? VIDEO_RATES : RATES;
  }
  setRate(r: number) {
    if (this.video && this.driver) {
      this.vidRate = r;
      localStorage.setItem(VIDEO_RATE_KEY, String(r));
    } else {
      this.mapRate = r;
      localStorage.setItem(RATE_KEY, String(r));
    }
  }
  setVideo(on: boolean) {
    this.video = on;
    localStorage.setItem(VIDEO_KEY, String(on));
  }
  setFollow(f: boolean) {
    this.follow = f;
    localStorage.setItem(FOLLOW_KEY, String(f));
  }

  /** Called when the active trip changes: reset to the start, paused. */
  syncTrip() {
    const trip = this.trip;
    const id = trip?.id ?? null;
    if (id === this.tripId) return;
    this.tripId = id;
    this.pause();
    this.time = null;
  }

  play() {
    const trip = this.trip;
    if (!trip) return;
    if (this.time === null || this.time >= trip.end) this.time = trip.start;
    this.playing = true;
    this.driver?.play();
    this.last = performance.now();
    cancelAnimationFrame(this.raf);
    this.raf = requestAnimationFrame(this.tick);
  }

  pause() {
    this.playing = false;
    this.driver?.pause();
    cancelAnimationFrame(this.raf);
  }

  toggle() {
    if (this.playing) this.pause();
    else this.play();
  }

  seek(t: number) {
    const trip = this.trip;
    if (!trip) return;
    this.time = Math.min(trip.end, Math.max(trip.start, t));
  }

  /** Step by a number of seconds of trip time. */
  step(seconds: number) {
    const trip = this.trip;
    if (!trip) return;
    this.seek((this.time ?? trip.start) + seconds * 1000);
  }

  /** Jump to the next/previous recorded point (exact data, no interpolation). */
  stepPoint(dir: 1 | -1) {
    const trip = this.trip;
    if (!trip) return;
    const t = this.time ?? trip.start;
    let i = nearestByTime(trip.points, t);
    if (dir > 0 && trip.points[i].time <= t) i++;
    if (dir < 0 && trip.points[i].time >= t) i--;
    i = Math.max(0, Math.min(trip.points.length - 1, i));
    this.seek(trip.points[i].time);
  }

  stop() {
    this.pause();
    this.time = null;
  }

  private tick = (now: number) => {
    const trip = this.trip;
    if (!trip || !this.playing || this.time === null) return;
    const dt = Math.min(250, now - this.last); // don't leap after a background tab
    this.last = now;
    const mode = this.driver?.state() ?? 'idle';
    if (mode === 'loading') {
      this.raf = requestAnimationFrame(this.tick);
      return;
    }
    let t = mode === 'playing' ? Math.max(this.time, this.driver!.time()) : this.time + dt * this.rate;
    // skip recording gaps instead of sitting still
    let j = nearestByTime(trip.points, this.time);
    if (trip.points[j].time > this.time) j = Math.max(0, j - 1);
    const a = trip.points[j];
    const next = trip.points[j + 1];
    if (next && next.time - a.time > PLAYBACK_GAP_MS && t > a.time) t = Math.max(t, next.time);
    if (t >= trip.end) {
      this.time = trip.end;
      this.pause();
      return;
    }
    this.time = t;
    this.raf = requestAnimationFrame(this.tick);
  };
}

export const playback = new Playback();
