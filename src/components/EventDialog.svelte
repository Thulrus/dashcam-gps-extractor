<script lang="ts">
  import { onDestroy, onMount, untrack } from 'svelte';
  import Icon from './Icon.svelte';
  import { app } from '../lib/state.svelte';
  import { playback } from '../lib/playback.svelte';
  import { eventRange } from '../lib/event.svelte';
  import { camerasIn } from '../lib/clips';
  import { cutMp4, cutTs, piecesFor, wholeFiles, type EventFormat } from '../lib/video/export';
  import { download, toGpx } from '../lib/export';
  import { summarize, type Trip } from '../lib/trips';
  import { fmtTime } from '../lib/units';

  let { trip, onclose }: { trip: Trip; onclose: () => void } = $props();

  let dialog: HTMLDialogElement;
  // initial range: ±15 s around the playhead (later edits are the user's)
  const center = untrack(() => playback.time ?? trip.start);
  let from = $state(untrack(() => Math.max(trip.start, center - 15_000)));
  let to = $state(untrack(() => Math.min(trip.end, center + 15_000)));
  let format = $state<EventFormat>((localStorage.getItem('dgps.eventFormat') as EventFormat) || 'mp4');
  let withGpx = $state(localStorage.getItem('dgps.eventGpx') !== 'false');
  let busy = $state(false);
  let progress = $state(0);
  let done = $state('');
  let failed = $state('');

  const cameras = $derived(camerasIn(app.clips, from, to, app.fileNames));
  /** cameras the user unticked (everything else is included) */
  let off = $state<Record<string, boolean>>({});

  $effect(() => {
    eventRange.range = { from, to };
  });
  onDestroy(() => (eventRange.range = null));
  onMount(() => dialog.show());

  const span = $derived(Math.max(0, to - from));
  const pieces = $derived(
    cameras.filter((c) => !off[c.key]).map((c) => ({ camera: c, pieces: piecesFor(app.clips, c.key, from, to, (i) => app.fileAt(i)) })),
  );
  const nonTs = $derived(pieces.some((p) => p.pieces.some((x) => app.files[x.clip.file]?.container !== 'mpeg-ts')));
  const estBytes = $derived(
    pieces.reduce((n, p) => n + p.pieces.reduce((m, x) => m + ((x.to - x.from) / Math.max(1, x.duration)) * x.file.size, 0), 0),
  );

  function clampRange() {
    from = Math.max(trip.start, Math.min(from, to - 1000));
    to = Math.min(trip.end, Math.max(to, from + 1000));
  }
  function nudge(which: 'from' | 'to', s: number) {
    if (which === 'from') from += s * 1000;
    else to += s * 1000;
    clampRange();
  }
  function usePlayhead(which: 'from' | 'to') {
    const t = playback.time ?? trip.start;
    if (which === 'from') from = t;
    else to = t;
    clampRange();
  }
  function around(sec: number) {
    const t = playback.time ?? center;
    from = Math.max(trip.start, t - sec * 1000);
    to = Math.min(trip.end, t + sec * 1000);
  }
  function fmtSpan(ms: number) {
    const s = Math.round(ms / 1000);
    return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`;
  }
  function stamp(t: number) {
    const d = new Date(t);
    const p = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}.${p(d.getMinutes())}.${p(d.getSeconds())}`;
  }
  const sizeLabel = (b: number) => (b > 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(b / 1e6))} MB`);

  async function save() {
    busy = true;
    failed = '';
    done = '';
    localStorage.setItem('dgps.eventFormat', format);
    localStorage.setItem('dgps.eventGpx', String(withGpx));
    const base = `Dashcam ${stamp(from)} (${fmtSpan(span).replace(/ /g, '')})`;
    let count = 0;
    try {
      for (const [k, { camera: cam, pieces: ps }] of pieces.entries()) {
        if (!ps.length) continue;
        const isTs = ps.every((x) => app.files[x.clip.file]?.container === 'mpeg-ts');
        if (!isTs) {
          for (const f of wholeFiles(ps)) {
            download(f, f.name);
            count++;
          }
          continue;
        }
        const blob =
          format === 'mp4'
            ? await cutMp4(ps, (f) => (progress = (k + f) / pieces.length))
            : await cutTs(ps);
        download(blob, `${base} ${cam.label.toLowerCase()}.${format}`);
        count++;
        await new Promise((r) => setTimeout(r, 400)); // browsers throttle back-to-back downloads
      }
      if (withGpx) {
        const pts = trip.points.filter((p) => p.time >= from && p.time <= to);
        if (pts.length) {
          download(new Blob([toGpx([summarize(0, pts)])], { type: 'application/gpx+xml' }), `${base}.gpx`);
          count++;
        }
      }
      done = `Saved ${count} ${count === 1 ? 'file' : 'files'} to your Downloads folder.`;
    } catch (e) {
      failed = e instanceof Error ? e.message : String(e);
    } finally {
      busy = false;
      progress = 0;
    }
  }
</script>

<svelte:window onkeydown={(e) => { if (e.key === 'Escape') dialog.close(); }} />

<dialog bind:this={dialog} onclose={onclose} aria-labelledby="save-title">
  <form method="dialog" class="inner" onsubmit={(e) => e.preventDefault()}>
    <header>
      <h2 id="save-title"><Icon name="scissors" size={16} /> Save event</h2>
      <button type="button" class="x" onclick={() => dialog.close()} aria-label="Close"><Icon name="x" /></button>
    </header>
    <p class="lede">Cut out the footage around a moment. It's highlighted on the timeline, so you can keep scrubbing while this is open.</p>

    <div class="presets" role="group" aria-label="Quick ranges">
      <span>Around the playhead:</span>
      {#each [10, 15, 30, 60] as s}<button type="button" class="chip" onclick={() => around(s)}>±{s < 60 ? `${s} s` : '1 min'}</button>{/each}
    </div>

    <div class="range">
      {#each [['from', 'Start', from], ['to', 'End', to]] as [key, label, val]}
        <div class="end">
          <span class="lbl">{label}</span>
          <strong class="tabular">{fmtTime(val as number)}</strong>
          <div class="nudge">
            <button type="button" onclick={() => nudge(key as 'from', -5)} aria-label="{label} 5 seconds earlier">−5 s</button>
            <button type="button" onclick={() => nudge(key as 'from', 5)} aria-label="{label} 5 seconds later">+5 s</button>
            <button type="button" onclick={() => usePlayhead(key as 'from')} title="Set to the current playback position">Use playhead</button>
          </div>
        </div>
      {/each}
      <p class="span tabular">Length: <strong>{fmtSpan(span)}</strong></p>
    </div>

    <fieldset>
      <legend>Cameras</legend>
      {#if !cameras.length}<p class="muted">No video covers this time range.</p>{/if}
      {#each cameras as c}
        <label class="check"><input type="checkbox" checked={!off[c.key]} onchange={(e) => (off[c.key] = !e.currentTarget.checked)} /> {c.label}</label>
      {/each}
    </fieldset>

    <fieldset>
      <legend>Format</legend>
      <label class="radio"><input type="radio" bind:group={format} value="mp4" />
        <span><strong>MP4</strong>: plays on phones, Macs, Windows and in browsers. Recommended for sharing.</span></label>
      <label class="radio"><input type="radio" bind:group={format} value="ts" />
        <span><strong>Original (.ts)</strong>: exact bytes from the camera, fastest. Plays in VLC.</span></label>
      <p class="muted">Either way the video isn't re-encoded, so there's no quality loss.
        {#if nonTs}Some clips are MP4/MOV files; those are saved whole.{/if}</p>
    </fieldset>

    <label class="check"><input type="checkbox" bind:checked={withGpx} /> Also save the GPS track for this stretch (.gpx)</label>

    {#if failed}<p class="err" role="alert">Couldn't save: {failed}</p>{/if}
    {#if done}<p class="ok" role="status"><Icon name="check" size={14} /> {done}</p>{/if}

    <footer>
      <span class="muted tabular">{pieces.filter((p) => p.pieces.length).length} video {pieces.length === 1 ? 'file' : 'files'} · about {sizeLabel(estBytes)}</span>
      <button type="button" class="btn" onclick={() => dialog.close()}>Close</button>
      <button type="button" class="btn primary" onclick={save} disabled={busy || !pieces.some((p) => p.pieces.length)}>
        {#if busy}Saving… {Math.round(progress * 100)}%{:else}<Icon name="download" size={14} /> Save{/if}
      </button>
    </footer>
  </form>
</dialog>

<style>
  dialog {
    border: 1px solid var(--border);
    border-radius: 14px;
    padding: 0;
    width: min(520px, calc(100vw - 24px));
    background: var(--surface-1);
    color: var(--ink);
    box-shadow: var(--shadow);
    /* non-modal: float at the side so the map, video and timeline stay usable */
    position: fixed;
    inset: 64px 16px auto auto;
    margin: 0;
    z-index: 40;
    max-height: calc(100vh - 80px);
    overflow: auto;
  }
  @media (max-width: 640px) {
    dialog {
      inset: auto 12px 12px 12px;
      width: auto;
    }
  }
  .inner {
    padding: 16px 18px;
    display: grid;
    gap: 12px;
  }
  header {
    display: flex;
    justify-content: space-between;
    align-items: center;
  }
  h2 {
    font-size: 16px;
    display: flex;
    gap: 6px;
    align-items: center;
  }
  .x {
    border: 0;
    background: transparent;
    cursor: pointer;
    color: var(--ink-2);
    padding: 4px;
    border-radius: 6px;
  }
  .lede,
  .muted {
    margin: 0;
    color: var(--ink-2);
    font-size: 13px;
  }
  .presets {
    display: flex;
    gap: 6px;
    align-items: center;
    flex-wrap: wrap;
    font-size: 13px;
    color: var(--ink-2);
  }
  .chip,
  .nudge button {
    border: 1px solid var(--border-strong);
    background: var(--surface-1);
    border-radius: 14px;
    padding: 3px 10px;
    cursor: pointer;
    font-size: 12px;
    color: var(--ink);
  }
  .chip:hover,
  .nudge button:hover {
    background: var(--surface-2);
  }
  .range {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px;
    background: var(--surface-2);
    border-radius: 10px;
    padding: 10px 12px;
  }
  .end {
    display: grid;
    gap: 2px;
  }
  .lbl {
    font-size: 12px;
    color: var(--ink-2);
  }
  .end strong {
    font-size: 18px;
  }
  .nudge {
    display: flex;
    gap: 4px;
    flex-wrap: wrap;
    margin-top: 4px;
  }
  .span {
    grid-column: 1 / -1;
    margin: 0;
    font-size: 13px;
    color: var(--ink-2);
  }
  fieldset {
    border: 0;
    padding: 0;
    margin: 0;
    display: grid;
    gap: 6px;
  }
  legend {
    font-weight: 600;
    font-size: 13px;
    margin-bottom: 4px;
  }
  .check,
  .radio {
    display: flex;
    gap: 8px;
    align-items: flex-start;
    font-size: 13px;
    cursor: pointer;
  }
  .radio span {
    color: var(--ink-2);
  }
  .radio strong {
    color: var(--ink);
  }
  input {
    accent-color: var(--accent);
    margin-top: 2px;
  }
  footer {
    display: flex;
    gap: 8px;
    align-items: center;
    justify-content: flex-end;
    border-top: 1px solid var(--border);
    padding-top: 12px;
  }
  footer .muted {
    margin-right: auto;
    font-size: 12px;
  }
  .btn:disabled {
    opacity: 0.6;
    cursor: progress;
  }
  .err {
    color: var(--critical);
    margin: 0;
    font-size: 13px;
  }
  .ok {
    margin: 0;
    font-size: 13px;
    display: flex;
    gap: 6px;
    align-items: center;
  }
  .ok :global(svg) {
    color: var(--good);
  }
</style>
