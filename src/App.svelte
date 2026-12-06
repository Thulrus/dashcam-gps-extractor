<script lang="ts">
  import Charts from './components/Charts.svelte';
  import ExportMenu from './components/ExportMenu.svelte';
  import Icon from './components/Icon.svelte';
  import Landing from './components/Landing.svelte';
  import Sidebar from './components/Sidebar.svelte';
  import PlaybackBar from './components/PlaybackBar.svelte';
  import PrivacyBadge from './components/PrivacyBadge.svelte';
  import { playback } from './lib/playback.svelte';
  import { app, filesFromDrop, filesFromInput } from './lib/state.svelte';
  import { REPO_URL } from './lib/meta';

  let dragDepth = $state(0);
  let addInput = $state<HTMLInputElement>();
  let notice = $state('');

  // theme
  const media = window.matchMedia('(prefers-color-scheme: dark)');
  let systemDark = $state(media.matches);
  media.addEventListener('change', (e) => (systemDark = e.matches));
  const dark = $derived(app.theme === 'dark' || (app.theme === 'system' && systemDark));
  $effect(() => {
    if (app.theme === 'system') delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = app.theme;
  });

  const hasData = $derived(app.files.length > 0);
  const chartTrip = $derived(app.activeTrip);
  let largeVideo = $state(false);
  const tripHasVideo = $derived(!!chartTrip && app.clips.some((c) => c.end > chartTrip.start && c.start < chartTrip.end));
  const showVideo = $derived(playback.video && tripHasVideo);
  $effect(() => {
    void app.activeTrip;
    playback.syncTrip();
  });

  function hasFiles(e: DragEvent) {
    return e.dataTransfer?.types.includes('Files');
  }
  async function onDrop(e: DragEvent) {
    e.preventDefault();
    dragDepth = 0;
    if (!e.dataTransfer) return;
    const files = await filesFromDrop(e.dataTransfer);
    report(app.addFiles(files), files.length);
  }
  function onPick(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const files = filesFromInput(input.files);
    report(app.addFiles(files), files.length);
    input.value = '';
  }
  function report(added: number, offered: number) {
    if (offered && !added) {
      notice = 'No new video files found. Supported: .ts, .mts, .m2ts, .mp4, .mov';
      setTimeout(() => (notice = ''), 4000);
    }
  }
  const themes = [
    { id: 'system', icon: 'monitor', label: 'Match system' },
    { id: 'light', icon: 'sun', label: 'Light' },
    { id: 'dark', icon: 'moon', label: 'Dark' },
  ] as const;
</script>

<svelte:window
  ondragenter={(e) => { if (hasFiles(e)) { e.preventDefault(); dragDepth++; } }}
  ondragover={(e) => { if (hasFiles(e)) e.preventDefault(); }}
  ondragleave={() => (dragDepth = Math.max(0, dragDepth - 1))}
  ondrop={onDrop}
/>

{#if !hasData}
  <Landing />
{:else}
  <div class="shell">
    <header>
      <div class="brand">
        <span class="logo"><Icon name="route" size={18} /></span>
        <span class="title hide-sm">Dashcam GPS Extractor</span>
        <PrivacyBadge />
        {#if app.sample}
          <span class="sample-tag" title="Generated demo footage and a made-up drive. Start over to use your own videos.">Sample footage</span>
        {/if}
      </div>
      <div class="tools">
        <div class="segmented" role="group" aria-label="Units">
          <button aria-pressed={app.units === 'metric'} onclick={() => app.setUnits('metric')}>km</button>
          <button aria-pressed={app.units === 'imperial'} onclick={() => app.setUnits('imperial')}>mi</button>
        </div>
        <div class="segmented hide-sm" role="group" aria-label="Theme">
          {#each themes as t}
            <button aria-pressed={app.theme === t.id} title={t.label} aria-label={t.label} onclick={() => app.setTheme(t.id)}>
              <Icon name={t.icon} size={14} />
            </button>
          {/each}
        </div>
        <button class="btn" onclick={() => addInput?.click()}><Icon name="plus" /> <span class="hide-sm">Add videos</span></button>
        <input bind:this={addInput} type="file" multiple accept=".ts,.mts,.m2ts,.mp4,.mov,.m4v,.avi,video/*" class="visually-hidden" onchange={onPick} />
        <button class="btn ghost" onclick={() => app.reset()} title="Clear everything and start over" aria-label="Start over">
          <span class="hide-sm">Start over</span><span class="show-sm"><Icon name="x" /></span>
        </button>
        <ExportMenu />
      </div>
    </header>

    <div class="body">
      <div class="side"><Sidebar /></div>
      <main>
        <div class="stage" class:with-video={showVideo} class:large-video={largeVideo}>
          <div class="map">
            {#await import('./components/MapView.svelte')}
              <p class="hint">Loading map…</p>
            {:then M}
              <M.default {dark} />
            {/await}
          </div>
          {#if showVideo && chartTrip}
            <div class="video">
              {#await import('./components/VideoPanel.svelte') then V}
                <V.default trip={chartTrip} bind:large={largeVideo} />
              {/await}
            </div>
          {/if}
        </div>
        {#if chartTrip}
          <PlaybackBar trip={chartTrip} {dark} />
        {/if}
        <div class="bottom">
          {#if chartTrip}
            <Charts trip={chartTrip} {dark} />
          {:else if app.trips.length > 1}
            <p class="hint">Select a trip to see its speed and altitude over time.</p>
          {:else if app.busy}
            <p class="hint">Reading GPS data…</p>
          {:else}
            <p class="hint">No GPS data to chart.</p>
          {/if}
        </div>
      </main>
    </div>
    <footer>
      <span><Icon name="lock" size={12} /> Your videos are processed on this device and never uploaded.</span>
      <a href={REPO_URL} target="_blank" rel="noopener"><Icon name="github" size={12} /> GitHub</a>
    </footer>
  </div>
{/if}

{#if dragDepth > 0}
  <div class="drop-overlay" aria-hidden="true">
    <div><Icon name="upload" size={32} /><p>Drop videos or folders to add them</p></div>
  </div>
{/if}

{#if notice}
  <div class="toast" role="status">{notice}</div>
{/if}

<style>
  .shell {
    height: 100%;
    display: grid;
    grid-template-rows: auto 1fr auto;
  }
  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 10px 14px;
    background: var(--surface-1);
    border-bottom: 1px solid var(--border);
    flex-wrap: wrap;
  }
  .brand {
    display: flex;
    align-items: center;
    gap: 10px;
    font-weight: 600;
  }
  .logo {
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    border-radius: 8px;
    background: var(--accent);
    color: #fff;
  }
  .tools {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .tools .segmented button {
    display: inline-flex;
    align-items: center;
    height: 28px;
  }
  .body {
    display: grid;
    grid-template-columns: 340px 1fr;
    min-height: 0;
  }
  .side {
    min-height: 0;
    border-right: 1px solid var(--border);
  }
  main {
    display: grid;
    grid-template-rows: 1fr auto 200px;
    min-height: 0;
    min-width: 0;
  }
  .stage {
    display: grid;
    grid-template-columns: 1fr;
    min-height: 0;
  }
  .stage.with-video {
    grid-template-columns: minmax(0, 1fr) minmax(320px, 46%);
  }
  .stage.with-video.large-video {
    grid-template-columns: minmax(260px, 32%) minmax(0, 1fr);
  }
  .map {
    min-height: 0;
    min-width: 0;
  }
  .video {
    min-height: 0;
    min-width: 0;
    border-left: 1px solid var(--border);
  }
  .bottom {
    background: var(--surface-1);
    border-top: 1px solid var(--border);
    min-height: 0;
  }
  .hint {
    height: 100%;
    margin: 0;
    display: grid;
    place-items: center;
    color: var(--ink-2);
    padding: 16px;
    text-align: center;
  }
  footer {
    display: flex;
    justify-content: space-between;
    padding: 4px 14px;
    font-size: 11px;
    color: var(--ink-3);
    border-top: 1px solid var(--border);
    background: var(--surface-1);
  }
  footer span,
  footer a {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    color: inherit;
    text-decoration: none;
  }
  @media (max-width: 900px) {
    .shell {
      height: auto;
      min-height: 100%;
    }
    .body {
      grid-template-columns: 1fr;
    }
    .side {
      border-right: 0;
      order: 2;
    }
    main {
      grid-template-rows: auto auto auto;
    }
    .stage,
    .stage.with-video,
    .stage.with-video.large-video {
      grid-template-columns: 1fr;
      grid-template-rows: auto 50vh;
    }
    .stage:not(.with-video) {
      grid-template-rows: 55vh;
    }
    .video {
      order: -1;
      aspect-ratio: 16 / 10;
      border-left: 0;
    }
  }
  .show-sm {
    display: none;
  }
  @media (max-width: 640px) {
    .hide-sm {
      display: none;
    }
    .show-sm {
      display: inline-flex;
    }
    .segmented.hide-sm {
      display: none;
    }
    header {
      flex-wrap: nowrap;
      padding: 8px 10px;
      gap: 6px;
    }
    .brand {
      gap: 6px;
      min-width: 0;
    }
    .tools {
      flex-wrap: nowrap;
      gap: 4px;
    }
    .tools .segmented button {
      padding: 4px 7px;
    }
  }
  .drop-overlay {
    position: fixed;
    inset: 0;
    z-index: 50;
    background: color-mix(in srgb, var(--accent) 14%, transparent);
    backdrop-filter: blur(2px);
    display: grid;
    place-items: center;
    pointer-events: none;
  }
  .drop-overlay div {
    background: var(--surface-1);
    border: 2px dashed var(--accent);
    border-radius: 16px;
    padding: 28px 40px;
    text-align: center;
    color: var(--accent);
    box-shadow: var(--shadow);
  }
  .drop-overlay p {
    color: var(--ink);
    font-weight: 600;
    margin: 8px 0 0;
  }
  .sample-tag {
    font-size: 12px;
    font-weight: 600;
    padding: 3px 9px;
    border-radius: 999px;
    color: var(--accent-ink);
    background: var(--accent-soft);
    white-space: nowrap;
  }
  .toast {
    position: fixed;
    bottom: 20px;
    left: 50%;
    transform: translateX(-50%);
    background: var(--ink);
    color: var(--page);
    padding: 10px 16px;
    border-radius: 8px;
    box-shadow: var(--shadow);
    z-index: 60;
  }
</style>
