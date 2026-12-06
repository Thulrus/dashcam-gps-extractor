<script lang="ts">
  import Icon from './Icon.svelte';
  import PrivacyDetails from './PrivacyDetails.svelte';
  import { app, filesFromInput } from '../lib/state.svelte';
  import { REPO_URL, SUPPORTED } from '../lib/meta';
  import { sample } from '../lib/sample.svelte';
  import { onMount } from 'svelte';

  let fileInput: HTMLInputElement;
  let folderInput: HTMLInputElement;

  function onPick(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    app.addFiles(filesFromInput(input.files));
    input.value = '';
  }

  onMount(() => void sample.probe());
  const mb = $derived(Math.max(1, Math.round(sample.bytes / 1e6)));
</script>

<main class="landing">
  <div class="hero">
    <div class="brand">
      <span class="logo"><Icon name="route" size={22} /></span>
      <span>Dashcam GPS Extractor</span>
    </div>
    <h1>See where your dashcam has been.</h1>
    <p class="lede">
      Drop in your dashcam videos to pull out the hidden GPS track. You get the route on a map
      beside the video, so you can click where something happened and see it, then save just
      that moment, or the whole track as GPX, KML or CSV.
    </p>

    <div class="drop" role="region" aria-label="Drop zone">
      <Icon name="upload" size={28} />
      <p class="drop-title">Drag video files or a whole SD-card folder here</p>
      <p class="drop-sub">.TS, .MP4, .MOV — front and rear clips are merged automatically</p>
      <div class="actions">
        <button class="btn primary" onclick={() => fileInput.click()}><Icon name="film" /> Choose videos</button>
        <button class="btn" onclick={() => folderInput.click()}><Icon name="folder" /> Choose a folder</button>
      </div>
      {#if sample.bytes}
        <div class="try">
          {#if sample.loading}
            <span class="try-progress" role="status">
              Downloading sample footage… {Math.round(sample.progress * 100)}%
              <progress max="1" value={sample.progress}></progress>
            </span>
          {:else}
            <span>No footage handy?</span>
            <button class="link" onclick={() => sample.load()}><Icon name="play" size={14} /> Try it with sample footage</button>
            <span class="try-size">({mb} MB, a made-up drive over the Golden Gate Bridge)</span>
          {/if}
        </div>
        {#if sample.error}<p class="try-error" role="alert">{sample.error}</p>{/if}
      {/if}
      <input bind:this={fileInput} type="file" multiple accept=".ts,.mts,.m2ts,.mp4,.mov,.m4v,.avi,video/*" class="visually-hidden" onchange={onPick} />
      <input bind:this={folderInput} type="file" webkitdirectory class="visually-hidden" onchange={onPick} />
    </div>

    <p class="privacy"><Icon name="shield" size={16} /> <span><strong>Your videos never leave your computer.</strong> Everything runs in your browser, and nothing is uploaded.</span></p>
  </div>

  <section class="info">
    <div class="private-card">
      <h2><Icon name="shield" size={16} /> Private by design</h2>
      <PrivacyDetails />
    </div>
    <div>
      <h2>How it works</h2>
      <ol>
        <li>Many dashcams hide a GPS log inside each video file, encrypted or in a format of their own.</li>
        <li>This tool reads only those small metadata blocks, so even hours of 4K footage take seconds.</li>
        <li>Clips are stitched into trips, and duplicates from front and rear cameras are removed.</li>
        <li>Watch the video next to the map: click a spot on the route and the footage jumps there.</li>
        <li>Save the moment you need as one MP4 or the original file, even across clips, with no quality loss.</li>
      </ol>
    </div>
    <div>
      <h2>Supported cameras</h2>
      <ul class="supported">
        {#each SUPPORTED as s}
          <li><strong>{s.format}</strong> <span>{s.brands}</span></li>
        {/each}
      </ul>
      <p class="more">
        Camera not working? <a href="{REPO_URL}/issues/new?template=camera.yml" target="_blank" rel="noopener">Tell us about it</a>
        and we'll try to add it.
      </p>
    </div>
  </section>

  <footer>
    <a href={REPO_URL} target="_blank" rel="noopener"><Icon name="github" size={14} /> Source on GitHub</a>
    <span>·</span>
    <span>GPL-3.0 · decoders based on <a href="https://exiftool.org" target="_blank" rel="noopener">ExifTool</a></span>
  </footer>
</main>

<style>
  .landing {
    min-height: 100%;
    display: flex;
    flex-direction: column;
    align-items: center;
    padding: 48px 20px 24px;
    gap: 48px;
  }
  .hero {
    max-width: 680px;
    width: 100%;
    text-align: center;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 16px;
  }
  .brand {
    display: inline-flex;
    align-items: center;
    gap: 10px;
    font-weight: 600;
    color: var(--ink-2);
  }
  .logo {
    display: grid;
    place-items: center;
    width: 36px;
    height: 36px;
    border-radius: 10px;
    background: var(--accent);
    color: #fff;
  }
  h1 {
    font-size: clamp(28px, 5vw, 40px);
    letter-spacing: -0.02em;
    margin-top: 8px;
  }
  .lede {
    color: var(--ink-2);
    font-size: 16px;
    margin: 0;
    max-width: 560px;
  }
  .drop {
    margin-top: 12px;
    width: 100%;
    border: 2px dashed var(--border-strong);
    border-radius: 16px;
    background: var(--surface-1);
    padding: 32px 20px;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    color: var(--accent);
  }
  .drop-title {
    margin: 6px 0 0;
    font-size: 16px;
    font-weight: 600;
    color: var(--ink);
  }
  .drop-sub {
    margin: 0;
    color: var(--ink-2);
    font-size: 13px;
  }
  .actions {
    display: flex;
    gap: 8px;
    margin-top: 14px;
    flex-wrap: wrap;
    justify-content: center;
  }
  .try {
    margin-top: 14px;
    padding-top: 14px;
    border-top: 1px solid var(--border);
    width: min(100%, 460px);
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    align-items: center;
    gap: 4px 6px;
    font-size: 14px;
    color: var(--ink-2);
  }
  .link {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 0;
    border: 0;
    background: none;
    color: var(--accent);
    font: inherit;
    font-weight: 600;
    cursor: pointer;
  }
  .link:hover {
    text-decoration: underline;
  }
  .try-size {
    font-size: 12px;
    flex-basis: 100%;
  }
  .try-progress {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
  }
  .try-progress progress {
    width: 220px;
    accent-color: var(--accent);
  }
  .try-error {
    margin: 6px 0 0;
    color: var(--critical);
    font-size: 13px;
  }
  .privacy {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    color: var(--ink-2);
    font-size: 14px;
    margin: 0;
    padding: 8px 14px;
    border-radius: 10px;
    background: color-mix(in srgb, var(--good) 9%, transparent);
    border: 1px solid color-mix(in srgb, var(--good) 35%, transparent);
    text-align: left;
  }
  .privacy :global(svg) {
    color: var(--good);
    flex: none;
  }
  .privacy strong {
    color: var(--ink);
  }
  .private-card {
    grid-column: 1 / -1;
    background: var(--surface-1);
    border: 1px solid var(--border);
    border-radius: 14px;
    padding: 18px 20px;
  }
  .private-card h2 {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .private-card h2 :global(svg) {
    color: var(--good);
  }
  .info {
    max-width: 880px;
    width: 100%;
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(300px, 1fr));
    gap: 32px;
  }
  .info h2 {
    font-size: 15px;
    margin-bottom: 10px;
  }
  .info ol {
    margin: 0;
    padding-left: 20px;
    color: var(--ink-2);
    display: grid;
    gap: 6px;
  }
  .supported {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 6px;
  }
  .supported li {
    display: grid;
    gap: 1px;
  }
  .supported span {
    color: var(--ink-2);
    font-size: 13px;
  }
  .more {
    color: var(--ink-2);
    font-size: 13px;
  }
  a {
    color: var(--accent-ink);
  }
  footer {
    margin-top: auto;
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
    justify-content: center;
    color: var(--ink-3);
    font-size: 12px;
  }
  footer a {
    color: var(--ink-2);
    display: inline-flex;
    align-items: center;
    gap: 4px;
    text-decoration: none;
  }
</style>
