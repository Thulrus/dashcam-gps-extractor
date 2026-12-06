<script lang="ts">
  import { onDestroy, onMount, untrack } from 'svelte';
  import Icon from './Icon.svelte';
  import EventDialog from './EventDialog.svelte';
  import { app } from '../lib/state.svelte';
  import { playback, type ClockDriver } from '../lib/playback.svelte';
  import { camerasIn, clipAt, type Clip } from '../lib/clips';
  import { TsPlayer } from '../lib/video/tsplayer';
  import { download } from '../lib/export';
  import type { Trip } from '../lib/trips';

  let { trip, large = $bindable(false) }: { trip: Trip; large?: boolean } = $props();

  const CAM_KEY = 'dgps.camera';
  let video: HTMLVideoElement;
  /** the camera the user picked; shown whenever this trip has it */
  let preferred = $state(localStorage.getItem(CAM_KEY) ?? 'f');
  let status = $state<'idle' | 'loading' | 'ready' | 'error'>('idle');
  let errorMsg = $state('');
  let muted = $state(localStorage.getItem('dgps.muted') === 'true');
  let showSave = $state(false);

  const cameras = $derived(camerasIn(app.clips, trip.start, trip.end, app.fileNames));
  const camera = $derived(cameras.some((c) => c.key === preferred) ? preferred : (cameras[0]?.key ?? preferred));

  const now = $derived(playback.time ?? trip.start);
  const clip = $derived(clipAt(app.clips, camera, now));
  const fileName = $derived(clip ? app.files[clip.file]?.name : undefined);
  const offset = $derived(clip ? Math.max(0, (now - clip.start) / 1000) : 0);

  let loaded: Clip | null = null;
  let source: { destroy(): void; seek(t: number): void } | null = null;

  function teardown() {
    source?.destroy();
    source = null;
    loaded = null;
  }

  function open(c: Clip, at: number) {
    teardown();
    const file = app.fileAt(c.file);
    if (!file) {
      status = 'error';
      errorMsg = 'This file is no longer available. Add it again to watch it.';
      return;
    }
    loaded = c;
    status = 'loading';
    errorMsg = '';
    const rec = app.files[c.file];
    if (rec?.container === 'mpeg-ts') {
      let p: TsPlayer;
      try {
        p = new TsPlayer(video, file, rec.duration ?? (c.end - c.start) / 1000);
      } catch (e) {
        status = 'error';
        errorMsg = e instanceof Error ? e.message : String(e);
        return;
      }
      p.onError = (m) => {
        status = 'error';
        errorMsg = m;
      };
      source = p;
      void p.load(at);
    } else {
      const url = URL.createObjectURL(file);
      video.src = url;
      video.currentTime = at;
      source = {
        seek(t) {
          video.currentTime = t;
        },
        destroy() {
          video.removeAttribute('src');
          video.load();
          URL.revokeObjectURL(url);
        },
      };
    }
  }

  // load the clip that covers the playhead
  $effect(() => {
    const c = clip;
    untrack(() => {
      if (!c) {
        if (loaded) teardown();
        status = 'idle';
        return;
      }
      if (loaded && loaded.file === c.file) return;
      open(c, Math.max(0, ((playback.time ?? trip.start) - c.start) / 1000));
    });
  });

  // follow jumps of the playhead (scrubbing, clicks on the map or charts)
  $effect(() => {
    const t = playback.time;
    untrack(() => {
      if (t === null || !loaded || status === 'error') return;
      const want = (t - loaded.start) / 1000;
      if (Math.abs(video.currentTime - want) > 0.4 && !(playback.playing && video.seeking)) {
        source?.seek(Math.max(0, want));
      }
    });
  });

  $effect(() => {
    // until the driver is registered, playback.rate is the map-only speed (e.g. 30×)
    video.playbackRate = playback.driver === driver ? playback.rate : 1;
  });
  $effect(() => {
    video.muted = muted;
    localStorage.setItem('dgps.muted', String(muted));
  });
  function pick(key: string) {
    preferred = key;
    localStorage.setItem(CAM_KEY, key);
  }

  function onReady() {
    if (status === 'loading') status = 'ready';
    if (playback.playing && video.paused && !video.ended) void video.play().catch(() => {});
  }
  function onVideoError() {
    if (!loaded) return;
    status = 'error';
    errorMsg = video.error?.message || 'This video could not be played in the browser.';
  }

  const driver: ClockDriver = {
    state() {
      if (!loaded || status === 'error' || status === 'idle') return 'idle';
      if (video.ended) return 'idle';
      if (status === 'loading' || video.seeking || video.readyState < 3) return 'loading';
      if (video.paused) {
        void video.play().catch(() => {});
        return 'loading';
      }
      return 'playing';
    },
    time() {
      return loaded ? loaded.start + video.currentTime * 1000 : (playback.time ?? trip.start);
    },
    play() {
      if (loaded && status === 'ready') void video.play().catch(() => {});
    },
    pause() {
      video.pause();
    },
  };

  onMount(() => {
    playback.driver = driver;
  });
  onDestroy(() => {
    if (playback.driver === driver) playback.driver = null;
    teardown();
  });

  function clock(s: number) {
    const m = Math.floor(s / 60);
    return `${m}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  }
  function saveClip() {
    if (!clip) return;
    const f = app.fileAt(clip.file);
    if (f) download(f, f.name);
  }
</script>

<section class="panel" aria-label="Dashcam video">
  <header>
    {#if cameras.length > 1}
      <div class="segmented" role="group" aria-label="Camera">
        {#each cameras as c}
          <button aria-pressed={camera === c.key} onclick={() => pick(c.key)}>{c.label}</button>
        {/each}
      </div>
    {:else if cameras.length === 1}
      <span class="cam">{cameras[0].label}</span>
    {/if}
    <span class="file tabular" title={fileName ? `${app.files[clip!.file]?.path} at ${clock(offset)}` : ''}>
      {#if fileName}<span class="fname"><span class="fhead">{fileName.slice(0, -12)}</span><span class="ftail">{fileName.slice(-12)}</span></span> <span class="at">{clip?.estimated ? '≈' : ''}{clock(offset)}</span>{/if}
    </span>
    <div class="actions">
      <button class="icon-btn" onclick={() => (muted = !muted)} aria-label={muted ? 'Unmute' : 'Mute'} title={muted ? 'Unmute' : 'Mute'}>
        <Icon name={muted ? 'volume-off' : 'volume'} size={16} />
      </button>
      <button class="icon-btn" onclick={() => (large = !large)} aria-label={large ? 'Smaller video' : 'Larger video'} title={large ? 'Smaller video' : 'Larger video'}>
        <Icon name={large ? 'shrink' : 'expand'} size={16} />
      </button>
      <button class="btn small" onclick={saveClip} disabled={!clip} title="Download this whole video file">
        <Icon name="download" size={14} /> <span class="hide-narrow">Clip</span>
      </button>
      <button class="btn small primary" onclick={() => (showSave = true)} title="Save a stretch of video around this moment">
        <Icon name="scissors" size={14} /> Save<span class="hide-narrow">&nbsp;event</span>
      </button>
    </div>
  </header>

  <div class="stage">
    <!-- svelte-ignore a11y_media_has_caption -->
    <video bind:this={video} playsinline preload="auto"
      oncanplay={onReady} onseeked={onReady} onerror={onVideoError}
      onclick={() => playback.toggle()}></video>
    {#if !clip}
      <div class="overlay">
        <Icon name="film" size={28} />
        <p>No {cameras.find((c) => c.key === camera)?.label.toLowerCase() ?? ''} video at this moment</p>
        <span>The camera may not have been recording, or that file wasn't added.</span>
      </div>
    {:else if status === 'loading'}
      <div class="overlay subtle"><span class="spinner" aria-label="Loading video"></span></div>
    {:else if status === 'error'}
      <div class="overlay">
        <Icon name="alert" size={24} />
        <p>Can't play this video here</p>
        <span>{errorMsg} You can still save it and open it in VLC.</span>
      </div>
    {/if}
  </div>
</section>

{#if showSave}
  <EventDialog {trip} onclose={() => (showSave = false)} />
{/if}

<style>
  .panel {
    container-type: inline-size;
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
    background: #000;
  }
  header {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 8px;
    background: var(--surface-1);
    border-bottom: 1px solid var(--border);
    min-width: 0;
  }
  .segmented button {
    padding: 3px 9px;
    font-size: 12px;
  }
  .cam {
    font-weight: 600;
    font-size: 12px;
  }
  .file {
    flex: 1;
    min-width: 0;
    display: flex;
    gap: 6px;
    font-size: 12px;
    color: var(--ink-2);
    overflow: hidden;
  }
  /* names differ at the end (time, camera letter), so truncate the start */
  .fname {
    font-family: var(--mono);
    display: flex;
    min-width: 0;
    white-space: nowrap;
    color: var(--ink);
  }
  .fhead {
    overflow: hidden;
    text-overflow: ellipsis;
    min-width: 1ch;
  }
  .ftail {
    flex: none;
  }
  .at {
    flex: none;
  }
  .actions {
    display: flex;
    align-items: center;
    gap: 4px;
    flex: none;
  }
  .icon-btn {
    width: 30px;
    height: 30px;
    display: grid;
    place-items: center;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--ink-2);
    cursor: pointer;
  }
  .icon-btn:hover {
    background: var(--surface-2);
    color: var(--ink);
  }
  .btn.small {
    height: 30px;
    padding: 0 10px;
    font-size: 13px;
  }
  .btn:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
  .stage {
    position: relative;
    flex: 1;
    min-height: 0;
    display: grid;
  }
  video {
    width: 100%;
    height: 100%;
    object-fit: contain;
    background: #000;
    cursor: pointer;
    min-height: 0;
  }
  .overlay {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 6px;
    text-align: center;
    padding: 16px;
    color: #cfcfcf;
    background: #0b0b0b;
  }
  .overlay.subtle {
    background: transparent;
    pointer-events: none;
  }
  .overlay p {
    margin: 4px 0 0;
    font-weight: 600;
    color: #fff;
  }
  .overlay span {
    font-size: 12px;
    color: #9c9c9c;
    max-width: 320px;
  }
  .spinner {
    width: 28px;
    height: 28px;
    border: 3px solid rgba(255, 255, 255, 0.25);
    border-top-color: #fff;
    border-radius: 50%;
    animation: spin 0.8s linear infinite;
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
  /* narrow panel: file name on its own row, shorter button labels */
  @container (max-width: 560px) {
    header {
      flex-wrap: wrap;
      row-gap: 4px;
    }
    .file {
      order: 3;
      flex-basis: 100%;
    }
    .actions {
      margin-left: auto;
    }
    .hide-narrow {
      display: none;
    }
  }
</style>
