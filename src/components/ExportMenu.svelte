<script lang="ts">
  import Icon from './Icon.svelte';
  import { app } from '../lib/state.svelte';
  import { FORMATS, download, exportTrips, tripName, type ExportFormat } from '../lib/export';

  let open = $state(false);
  let root: HTMLDivElement;

  const scope = $derived(app.selected === null ? 'all' : 'trip');

  function run(fmt: ExportFormat) {
    const trips = app.visibleTrips;
    if (!trips.length) return;
    const ext = fmt === 'geojson' ? 'geojson' : fmt;
    const base = trips.length === 1 ? tripName(trips[0]) : `Dashcam trips (${trips.length})`;
    download(exportTrips(trips, fmt, app.fileNames), `${base.replace(/[^\w .-]+/g, '_')}.${ext}`);
    open = false;
  }

  function onWindowClick(e: MouseEvent) {
    if (open && !root.contains(e.target as Node)) open = false;
  }
  function onKey(e: KeyboardEvent) {
    if (e.key === 'Escape') open = false;
  }
</script>

<svelte:window onclick={onWindowClick} onkeydown={onKey} />

<div class="menu" bind:this={root}>
  <button class="btn primary" aria-haspopup="menu" aria-expanded={open} disabled={!app.trips.length}
    onclick={() => (open = !open)}>
    <Icon name="download" /> <span class="label">Export</span> <span class="label"><Icon name="chevron" size={14} /></span>
  </button>
  {#if open}
    <div class="pop" role="menu">
      <p class="scope">{scope === 'all' ? `All ${app.trips.length} trips` : 'This trip'}</p>
      {#each FORMATS as f}
        <button role="menuitem" class="item" onclick={() => run(f.id)}>
          <strong>{f.label}</strong>
          <span>{f.hint}</span>
        </button>
      {/each}
    </div>
  {/if}
</div>

<style>
  .menu {
    position: relative;
  }
  .label {
    display: inline-flex;
  }
  @media (max-width: 640px) {
    .label {
      display: none;
    }
    .menu .btn {
      padding: 0 10px;
    }
  }
  .btn:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
  .pop {
    position: absolute;
    right: 0;
    top: calc(100% + 6px);
    z-index: 20;
    width: 260px;
    background: var(--surface-1);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    box-shadow: var(--shadow);
    padding: 6px;
  }
  .scope {
    margin: 4px 8px 6px;
    font-size: 12px;
    color: var(--ink-2);
  }
  .item {
    width: 100%;
    display: grid;
    text-align: left;
    gap: 1px;
    border: 0;
    background: transparent;
    padding: 8px;
    border-radius: 6px;
    cursor: pointer;
  }
  .item:hover,
  .item:focus-visible {
    background: var(--accent-soft);
    outline: none;
  }
  .item span {
    font-size: 12px;
    color: var(--ink-2);
  }
</style>
