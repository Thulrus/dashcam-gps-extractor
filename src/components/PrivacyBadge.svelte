<script lang="ts">
  import Icon from './Icon.svelte';
  import PrivacyDetails from './PrivacyDetails.svelte';

  let open = $state(false);
  let root: HTMLDivElement;
</script>

<svelte:window
  onclick={(e) => { if (open && !root.contains(e.target as Node)) open = false; }}
  onkeydown={(e) => { if (e.key === 'Escape') open = false; }}
/>

<div class="badge-wrap" bind:this={root}>
  <button class="badge" aria-expanded={open} aria-haspopup="dialog" onclick={() => (open = !open)}
    title="Your videos stay on this device">
    <Icon name="shield" size={14} /> <span>Private</span>
  </button>
  {#if open}
    <div class="pop" role="dialog" aria-label="Privacy">
      <h3>Your videos stay on this device</h3>
      <PrivacyDetails />
    </div>
  {/if}
</div>

<style>
  .badge-wrap {
    position: relative;
  }
  .badge {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 24px;
    padding: 0 9px 0 7px;
    border-radius: 12px;
    border: 1px solid color-mix(in srgb, var(--good) 45%, transparent);
    background: color-mix(in srgb, var(--good) 10%, transparent);
    color: var(--ink);
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
  }
  .badge :global(svg) {
    color: var(--good);
  }
  .badge:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .pop {
    position: absolute;
    top: calc(100% + 8px);
    left: 0;
    z-index: 30;
    width: min(380px, calc(100vw - 24px));
    background: var(--surface-1);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    box-shadow: var(--shadow);
    padding: 14px 16px;
    font-weight: 400;
  }
  h3 {
    font-size: 14px;
    margin-bottom: 10px;
  }
</style>
