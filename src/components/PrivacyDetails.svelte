<script lang="ts">
  import { REPO_URL } from '../lib/meta';
</script>

<ul class="privacy-list">
  <li>
    <strong>Your videos are never uploaded.</strong> The browser reads them straight from your disk and
    decodes them on your own computer. There is no server: this is a static web page.
  </li>
  <li>
    <strong>The only other site it talks to is the map.</strong> Map images come from
    <a href="https://openfreemap.org" target="_blank" rel="noopener">OpenFreeMap</a>. As with any online map,
    their server can see which area is on screen, but never your videos or GPS track.
  </li>
  <li>
    <strong>No accounts, cookies, analytics or tracking.</strong> Your unit and theme choices are saved in
    your own browser.
  </li>
  <li>
    <strong>Enforced, not just promised.</strong> A security policy built into the page blocks connections
    to anything except the map server. You can check this in your browser's developer tools (Network tab),
    or <a href={REPO_URL} target="_blank" rel="noopener">read the source code</a>.
  </li>
</ul>

<style>
  .privacy-list {
    margin: 0;
    padding: 0;
    list-style: none;
    display: grid;
    gap: 10px;
    color: var(--ink-2);
    font-size: 13px;
    line-height: 1.5;
  }
  strong {
    color: var(--ink);
    font-weight: 600;
  }
  a {
    color: var(--accent-ink);
  }
</style>
