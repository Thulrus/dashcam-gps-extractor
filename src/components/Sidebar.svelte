<script lang="ts">
  import Icon from './Icon.svelte';
  import { app } from '../lib/state.svelte';
  import { REPO_URL } from '../lib/meta';
  import { playback } from '../lib/playback.svelte';
  import { fmtAlt, fmtDate, fmtDist, fmtDuration, fmtSpeed, fmtTime } from '../lib/units';

  let filesOpen = $state(false);

  const totals = $derived({
    distance: app.trips.reduce((n, t) => n + t.distance, 0),
    moving: app.trips.reduce((n, t) => n + t.movingTime, 0),
    points: app.trips.reduce((n, t) => n + t.points.length, 0),
  });
  const noGps = $derived(app.files.filter((f) => f.status === 'nogps').length);
  const errors = $derived(app.files.filter((f) => f.status === 'error').length);
  const selectedTrip = $derived(app.trips.find((t) => t.id === app.selected));
  const tripClips = $derived(
    selectedTrip ? app.clips.filter((c) => c.end > selectedTrip.start && c.start < selectedTrip.end) : [],
  );

  function sizeMB(b: number) {
    return b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.round(b / 1e6)} MB`;
  }
</script>

<aside>
  {#if app.busy}
    <div class="progress" role="status" aria-live="polite">
      <div class="progress-row">
        <span>Reading videos… {app.doneCount} of {app.files.length}</span>
        <span class="tabular">{Math.round(app.overallProgress * 100)}%</span>
      </div>
      <div class="track"><div class="fill" style="width:{app.overallProgress * 100}%"></div></div>
    </div>
  {/if}

  {#if selectedTrip}
    <section class="detail">
      <button class="back btn ghost" onclick={() => app.select(null)}>← All trips</button>
      <h2>{fmtDate(selectedTrip.start)}</h2>
      <p class="sub tabular">{fmtTime(selectedTrip.start)} – {fmtTime(selectedTrip.end)}</p>
      <dl class="stats">
        <div><dt><Icon name="route" size={14} /> Distance</dt><dd>{fmtDist(selectedTrip.distance, app.units)}</dd></div>
        <div><dt><Icon name="clock" size={14} /> Driving time</dt><dd>{fmtDuration(selectedTrip.movingTime)}</dd></div>
        <div><dt><Icon name="gauge" size={14} /> Top speed</dt><dd>{fmtSpeed(selectedTrip.maxSpeed, app.units)}</dd></div>
        <div><dt><Icon name="gauge" size={14} /> Avg. moving speed</dt><dd>{fmtSpeed(selectedTrip.avgSpeed, app.units)}</dd></div>
        <div><dt><Icon name="film" size={14} /> Video files</dt><dd>{tripClips.length}</dd></div>
        {#if selectedTrip.minAlt !== undefined}
          <div class="wide"><dt><Icon name="mountain" size={14} /> Altitude range</dt><dd>{fmtAlt(selectedTrip.minAlt, app.units)} – {fmtAlt(selectedTrip.maxAlt, app.units)}</dd></div>
        {/if}
      </dl>
      <details class="clips">
        <summary>Video files in this trip</summary>
        <ul>
          {#each tripClips as c}
            <li>
              <button class="clip-link" title="Jump to {app.files[c.file]?.path}" onclick={() => playback.seek(Math.max(selectedTrip.start, c.start))}>
                <span class="tabular">{fmtTime(Math.max(selectedTrip.start, c.start))}</span> {app.files[c.file]?.name}
              </button>
            </li>
          {/each}
        </ul>
      </details>
    </section>
  {:else}
    <section>
      <div class="head">
        <h2>{app.trips.length} {app.trips.length === 1 ? 'trip' : 'trips'}</h2>
        {#if app.trips.length}
          <span class="sub tabular">{fmtDist(totals.distance, app.units)} · {fmtDuration(totals.moving)}</span>
        {/if}
      </div>
      {#if !app.trips.length && !app.busy}
        <p class="empty">
          No GPS data found in these files. If your dashcam records GPS, make sure it had a satellite fix, or
          <a href="{REPO_URL}/issues" target="_blank" rel="noopener">let us know your camera model</a>.
        </p>
      {/if}
      <ol class="trips">
        {#each app.trips as t (t.id)}
          <li>
            <button class="trip focusable" onclick={() => app.select(t.id)}
              onmouseenter={() => (app.hoverTime = null)}>
              <span class="trip-date">{fmtDate(t.start)}</span>
              <span class="trip-time tabular">{fmtTime(t.start)} – {fmtTime(t.end)}</span>
              <span class="trip-stats tabular">
                <span>{fmtDist(t.distance, app.units)}</span>
                <span>{fmtDuration(t.end - t.start)}</span>
                <span>max {fmtSpeed(t.maxSpeed, app.units)}</span>
              </span>
            </button>
          </li>
        {/each}
      </ol>
    </section>
  {/if}

  <section class="files">
    <button class="files-toggle" aria-expanded={filesOpen} onclick={() => (filesOpen = !filesOpen)}>
      <span>
        {app.files.length} video {app.files.length === 1 ? 'file' : 'files'}
        {#if noGps}<span class="muted"> · {noGps} without GPS</span>{/if}
        {#if errors}<span class="err"> · {errors} failed</span>{/if}
      </span>
      <span class="chev" class:open={filesOpen}><Icon name="chevron" size={14} /></span>
    </button>
    {#if filesOpen}
      <ul class="file-list">
        {#each app.files as f}
          <li class={f.status}>
            <span class="status" aria-hidden="true">
              {#if f.status === 'done'}<Icon name="check" size={14} />
              {:else if f.status === 'error'}<Icon name="alert" size={14} />
              {:else if f.status === 'nogps'}<Icon name="x" size={14} />
              {:else}<span class="spinner"></span>{/if}
            </span>
            <span class="fname" title={f.path}>{f.name}</span>
            <span class="fmeta tabular">
              {#if f.status === 'done'}{f.pointCount} pts
              {:else if f.status === 'nogps'}no GPS
              {:else if f.status === 'error'}error
              {:else if f.status === 'reading'}{Math.round(f.progress * 100)}%
              {:else}{sizeMB(f.size)}{/if}
            </span>
            {#if f.error}<span class="ferr">{f.error}</span>{/if}
          </li>
        {/each}
      </ul>
    {/if}
  </section>
</aside>

<style>
  aside {
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 12px;
    overflow-y: auto;
    height: 100%;
  }
  section {
    background: var(--surface-1);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 14px;
  }
  h2 {
    font-size: 16px;
  }
  .head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 8px;
  }
  .sub {
    color: var(--ink-2);
    font-size: 13px;
    margin: 2px 0 0;
  }
  .empty {
    color: var(--ink-2);
    font-size: 13px;
  }
  .empty a {
    color: var(--accent-ink);
  }
  .progress {
    background: var(--surface-1);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 10px 14px;
    font-size: 13px;
  }
  .progress-row {
    display: flex;
    justify-content: space-between;
    margin-bottom: 6px;
  }
  .track {
    height: 6px;
    border-radius: 3px;
    background: var(--surface-2);
    overflow: hidden;
  }
  .fill {
    height: 100%;
    background: var(--accent);
    border-radius: 3px;
    transition: width 0.2s;
  }
  .trips {
    list-style: none;
    margin: 0 -6px;
    padding: 0;
    display: grid;
    gap: 2px;
  }
  .trip {
    width: 100%;
    text-align: left;
    border: 0;
    background: transparent;
    border-radius: 8px;
    padding: 8px 8px;
    cursor: pointer;
    display: grid;
    gap: 1px;
  }
  .trip:hover {
    background: var(--accent-soft);
  }
  .trip-date {
    font-weight: 600;
  }
  .trip-time {
    color: var(--ink-2);
    font-size: 13px;
  }
  .trip-stats {
    display: flex;
    gap: 10px;
    font-size: 12px;
    color: var(--ink-2);
    margin-top: 2px;
  }
  .detail .back {
    margin: -6px 0 8px -8px;
    height: 28px;
    padding: 0 8px;
    color: var(--accent-ink);
  }
  .stats {
    margin: 14px 0 0;
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 12px 10px;
  }
  .stats div {
    min-width: 0;
  }
  .stats .wide {
    grid-column: 1 / -1;
  }
  .stats dt {
    display: flex;
    align-items: center;
    gap: 5px;
    color: var(--ink-2);
    font-size: 12px;
  }
  .stats dd {
    margin: 2px 0 0;
    font-size: 17px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }
  .clips {
    margin-top: 14px;
    font-size: 13px;
  }
  .clips summary {
    cursor: pointer;
    color: var(--ink-2);
  }
  .clips ul {
    margin: 6px 0 0;
    padding: 0;
    list-style: none;
    font-family: var(--mono);
    font-size: 12px;
    max-height: 220px;
    overflow: auto;
  }
  .clip-link {
    width: 100%;
    text-align: left;
    border: 0;
    background: transparent;
    padding: 3px 6px;
    border-radius: 6px;
    cursor: pointer;
    font: inherit;
    display: flex;
    gap: 8px;
  }
  .clip-link:hover {
    background: var(--accent-soft);
  }
  .clip-link span {
    color: var(--ink-2);
    font-family: var(--font);
    min-width: 78px;
  }
  .files {
    padding: 0;
    margin-top: auto;
  }
  .files-toggle {
    width: 100%;
    display: flex;
    justify-content: space-between;
    align-items: center;
    border: 0;
    background: transparent;
    padding: 12px 14px;
    cursor: pointer;
    font-size: 13px;
    font-weight: 500;
    text-align: left;
  }
  .muted {
    color: var(--ink-2);
    font-weight: 400;
  }
  .err {
    color: var(--critical);
  }
  .chev {
    display: inline-flex;
    transition: transform 0.15s;
    color: var(--ink-2);
  }
  .chev.open {
    transform: rotate(180deg);
  }
  .file-list {
    list-style: none;
    margin: 0;
    padding: 0 8px 8px;
    max-height: 320px;
    overflow: auto;
    font-size: 12px;
  }
  .file-list li {
    display: grid;
    grid-template-columns: 18px 1fr auto;
    align-items: center;
    gap: 6px;
    padding: 3px 6px;
    border-radius: 6px;
  }
  .fname {
    font-family: var(--mono);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .fmeta {
    color: var(--ink-2);
  }
  .ferr {
    grid-column: 2 / -1;
    color: var(--critical);
  }
  .status {
    display: inline-flex;
  }
  li.done .status {
    color: var(--good);
  }
  li.nogps {
    color: var(--ink-2);
  }
  li.error .status {
    color: var(--critical);
  }
  .spinner {
    width: 12px;
    height: 12px;
    border: 2px solid var(--grid);
    border-top-color: var(--accent);
    border-radius: 50%;
  }
  li.reading .spinner {
    animation: spin 0.8s linear infinite;
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
</style>
