<script lang="ts">
  import Icon from './Icon.svelte';
  import { playback } from '../lib/playback.svelte';
  import { app } from '../lib/state.svelte';
  import { eventRange } from '../lib/event.svelte';
  import { fmtTime } from '../lib/units';
  import type { Trip } from '../lib/trips';

  let { trip, dark }: { trip: Trip; dark: boolean } = $props();

  let canvas = $state<HTMLCanvasElement>();
  let wrap = $state<HTMLDivElement>();
  let width = $state(0);
  let resumeAfterScrub = false;

  const duration = $derived(trip.end - trip.start);
  const hasVideo = $derived(app.clips.some((c) => c.end > trip.start && c.start < trip.end));
  const current = $derived(playback.time ?? trip.start);

  function clock(ms: number) {
    const s = Math.max(0, Math.round(ms / 1000));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = String(s % 60).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
  }

  /** Max speed per pixel column, for the profile drawn behind the scrubber. */
  const columns = $derived.by(() => {
    const n = Math.max(1, Math.floor(width));
    const cols = new Float32Array(n).fill(-1);
    for (const p of trip.points) {
      const x = Math.min(n - 1, Math.floor(((p.time - trip.start) / (duration || 1)) * n));
      cols[x] = Math.max(cols[x], p.speed ?? 0);
    }
    return cols;
  });

  // redraw profile when data, size, theme or playhead changes
  $effect(() => {
    if (!canvas) return;
    const cols = columns;
    const frac = playback.time === null ? 0 : playback.fraction;
    void dark;
    const dpr = devicePixelRatio || 1;
    const h = canvas.clientHeight;
    canvas.width = cols.length * dpr;
    canvas.height = h * dpr;
    const ctx = canvas.getContext('2d')!;
    ctx.scale(dpr, dpr);
    const css = getComputedStyle(document.documentElement);
    const played = css.getPropertyValue('--accent').trim();
    const rest = css.getPropertyValue('--axis').trim();
    const max = Math.max(1, trip.maxSpeed);
    const cut = frac * cols.length;
    for (let x = 0; x < cols.length; x++) {
      if (cols[x] < 0) continue; // no data in this column (recording gap)
      const bh = Math.max(2, (cols[x] / max) * (h - 2));
      ctx.fillStyle = x < cut ? played : rest;
      ctx.fillRect(x, h - bh, 1, bh);
    }
  });

  $effect(() => {
    if (!wrap) return;
    const ro = new ResizeObserver(() => (width = wrap!.clientWidth));
    ro.observe(wrap);
    return () => ro.disconnect();
  });

  function onScrubStart() {
    resumeAfterScrub = playback.playing;
    playback.pause();
  }
  function onScrub(e: Event) {
    playback.seek(Number((e.currentTarget as HTMLInputElement).value));
  }
  function onScrubEnd() {
    if (resumeAfterScrub) playback.play();
    resumeAfterScrub = false;
  }

  function onKey(e: KeyboardEvent) {
    const el = e.target as HTMLElement;
    if (el.closest('input:not([type=range]), textarea, select, [contenteditable]')) return;
    const onRange = el instanceof HTMLInputElement && el.type === 'range';
    if ((e.key === ' ' || e.key === 'k') && el.closest('button, a, summary, [role=menuitem]')) return;
    if (e.key === ' ' || e.key === 'k') {
      e.preventDefault();
      playback.toggle();
    } else if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && !onRange) {
      e.preventDefault();
      const dir = e.key === 'ArrowRight' ? 1 : -1;
      if (e.altKey) playback.stepPoint(dir);
      else playback.step(dir * (e.shiftKey ? 30 : 5));
    } else if (e.key === 'Home' && !onRange) {
      playback.seek(trip.start);
    } else if (e.key === 'End' && !onRange) {
      playback.seek(trip.end);
    }
  }
</script>

<svelte:window onkeydown={onKey} />

<div class="bar">
  <button class="play" onclick={() => playback.toggle()} aria-label={playback.playing ? 'Pause' : 'Play trip'}
    title={playback.playing ? 'Pause (Space)' : 'Play (Space)'}>
    <Icon name={playback.playing ? 'pause' : 'play'} size={18} />
  </button>

  <div class="time tabular">
    <strong>{fmtTime(current)}</strong>
    <span>{clock(current - trip.start)} / {clock(duration)}</span>
  </div>

  <div class="scrub" bind:this={wrap}>
    <canvas bind:this={canvas} aria-hidden="true"></canvas>
    {#if eventRange.range}
      <div class="mark" style="left: {((eventRange.range.from - trip.start) / duration) * 100}%; width: {((eventRange.range.to - eventRange.range.from) / duration) * 100}%" aria-hidden="true"></div>
    {/if}
    <div class="head" style="left: {(playback.time === null ? 0 : playback.fraction) * 100}%"></div>
    <input type="range" min={trip.start} max={trip.end} step="1000" value={current}
      aria-label="Trip position" aria-valuetext="{fmtTime(current)}, {clock(current - trip.start)} into the trip"
      onpointerdown={onScrubStart} onpointerup={onScrubEnd} oninput={onScrub}
      onkeydown={(e) => { if (e.key === ' ') { e.preventDefault(); } }} />
  </div>

  <label class="rate">
    <span class="visually-hidden">Playback speed</span>
    <select value={playback.rate} onchange={(e) => playback.setRate(Number(e.currentTarget.value))} title="Playback speed">
      {#each playback.rates as r}<option value={r}>{r}×</option>{/each}
    </select>
  </label>

  {#if hasVideo}
    <button class="btn ghost follow" aria-pressed={playback.video} onclick={() => playback.setVideo(!playback.video)}
      title={playback.video ? 'Hide the video' : 'Show the dashcam video'}>
      <Icon name="film" size={15} /> <span class="hide-xs">Video</span>
    </button>
  {/if}

  <button class="btn ghost follow" aria-pressed={playback.follow} onclick={() => playback.setFollow(!playback.follow)}
    title="Keep the map centred on the car">
    <Icon name="crosshair" size={15} /> <span class="hide-xs">Follow</span>
  </button>
</div>


<style>
  .bar {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 8px 12px;
    background: var(--surface-1);
    border-top: 1px solid var(--border);
  }
  .play {
    flex: none;
    width: 38px;
    height: 38px;
    border-radius: 50%;
    border: 0;
    background: var(--accent);
    color: #fff;
    display: grid;
    place-items: center;
    cursor: pointer;
  }
  .play:hover {
    background: var(--accent-ink);
  }
  .play:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .time {
    flex: none;
    display: grid;
    line-height: 1.2;
    min-width: 96px;
  }
  .time span {
    font-size: 12px;
    color: var(--ink-2);
  }
  .scrub {
    position: relative;
    flex: 1;
    height: 38px;
    min-width: 80px;
  }
  canvas {
    position: absolute;
    inset: 4px 0 4px 0;
    width: 100%;
    height: calc(100% - 8px);
  }
  .mark {
    position: absolute;
    top: 0;
    bottom: 0;
    background: color-mix(in srgb, #f47230 22%, transparent);
    border-left: 2px solid #f47230;
    border-right: 2px solid #f47230;
    border-radius: 3px;
    pointer-events: none;
  }
  .head {
    position: absolute;
    top: 0;
    bottom: 0;
    width: 2px;
    margin-left: -1px;
    background: var(--ink);
    border-radius: 1px;
    pointer-events: none;
  }
  .head::before {
    content: '';
    position: absolute;
    top: -3px;
    left: -4px;
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: var(--ink);
    border: 2px solid var(--surface-1);
  }
  input[type='range'] {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    margin: 0;
    opacity: 0;
    cursor: pointer;
  }
  .scrub:has(input:focus-visible) {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
    border-radius: 4px;
  }
  select {
    height: 32px;
    border-radius: 8px;
    border: 1px solid var(--border-strong);
    background: var(--surface-1);
    color: var(--ink);
    padding: 0 6px;
    font: inherit;
    font-variant-numeric: tabular-nums;
    cursor: pointer;
  }
  .follow {
    height: 32px;
    color: var(--ink-2);
  }
  .follow[aria-pressed='true'] {
    color: var(--accent-ink);
    background: var(--accent-soft);
  }
  @media (max-width: 640px) {
    .bar {
      flex-wrap: wrap;
      gap: 8px 10px;
    }
    .scrub {
      order: 5;
      flex-basis: 100%;
    }
    .time {
      flex: 1;
    }
    .hide-xs {
      display: none;
    }
  }
</style>
