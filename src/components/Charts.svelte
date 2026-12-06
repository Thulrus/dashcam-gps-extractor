<script lang="ts">
  import uPlot from 'uplot';
  import 'uplot/dist/uPlot.min.css';
  import { onDestroy } from 'svelte';
  import { app } from '../lib/state.svelte';
  import { playback } from '../lib/playback.svelte';
  import type { Trip } from '../lib/trips';
  import { altUnit, convAlt, convSpeed, fmtTime, speedUnit } from '../lib/units';

  let { trip, dark }: { trip: Trip; dark: boolean } = $props();

  let speedEl: HTMLDivElement;
  let altEl = $state<HTMLDivElement>();
  let charts: uPlot[] = [];
  let fromChart = false;

  const hasAlt = $derived(trip.points.some((p) => p.alt !== undefined));

  function css(name: string) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  }

  /** x (seconds) + y arrays, with nulls across gaps so lines don't bridge them. */
  function series(get: (i: number) => number | undefined): [number[], (number | null)[]] {
    const xs: number[] = [];
    const ys: (number | null)[] = [];
    const pts = trip.points;
    pts.forEach((p, i) => {
      if (i > 0 && p.time - pts[i - 1].time > 60_000) {
        xs.push((pts[i - 1].time + 1000) / 1000);
        ys.push(null);
      }
      xs.push(p.time / 1000);
      const v = get(i);
      ys.push(v === undefined || !Number.isFinite(v) ? null : v);
    });
    return [xs, ys];
  }

  /** Vertical line at the playback position; click to seek. */
  function playheadPlugin(): uPlot.Plugin {
    return {
      hooks: {
        init: (u) => {
          u.over.style.cursor = 'pointer';
          u.over.addEventListener('click', (e) => {
            playback.seek(u.posToVal(e.offsetX, 'x') * 1000);
          });
        },
        draw: (u) => {
          const t = playback.time;
          if (t === null) return;
          const x = Math.round(u.valToPos(t / 1000, 'x', true));
          const ctx = u.ctx;
          ctx.save();
          ctx.strokeStyle = css('--ink');
          ctx.lineWidth = 2 * devicePixelRatio;
          ctx.beginPath();
          ctx.moveTo(x, u.bbox.top);
          ctx.lineTo(x, u.bbox.top + u.bbox.height);
          ctx.stroke();
          ctx.restore();
        },
      },
    };
  }

  function tooltipPlugin(unit: string, digits: number): uPlot.Plugin {
    let tip: HTMLDivElement;
    return {
      hooks: {
        init: (u) => {
          tip = document.createElement('div');
          tip.className = 'u-tip';
          tip.style.display = 'none';
          u.over.appendChild(tip);
        },
        setCursor: (u) => {
          const i = u.cursor.idx;
          const left = u.cursor.left ?? -1;
          if (i == null || left < 0) {
            tip.style.display = 'none';
            return;
          }
          const x = u.data[0][i];
          const y = u.data[1][i];
          tip.replaceChildren();
          const t = document.createElement('div');
          t.className = 'u-tip-time';
          t.textContent = fmtTime(x * 1000);
          const v = document.createElement('div');
          v.className = 'u-tip-val';
          v.textContent = y == null ? 'no data' : `${(y as number).toLocaleString(undefined, { maximumFractionDigits: digits })} ${unit}`;
          tip.append(t, v);
          tip.style.display = 'block';
          const w = u.over.clientWidth;
          const flip = left > w - 120;
          tip.style.left = flip ? '' : `${left + 10}px`;
          tip.style.right = flip ? `${w - left + 10}px` : '';
        },
      },
    };
  }

  /** Speed charts start at zero; altitude zooms to its own range. */
  const zeroBased = (_u: uPlot, min: number, max: number): uPlot.Range.MinMax => [Math.min(0, min), max > 0 ? max * 1.08 : 1];
  const padded = (_u: uPlot, min: number, max: number): uPlot.Range.MinMax => {
    const span = Math.max(max - min, 20);
    const mid = (max + min) / 2;
    return [Math.floor(mid - span * 0.65), Math.ceil(mid + span * 0.65)];
  };

  function make(el: HTMLElement, label: string, unit: string, ys: [number[], (number | null)[]], digits: number, range = zeroBased) {
    const accent = css('--accent');
    const ink2 = css('--ink-2');
    const grid = css('--grid');
    const axis = css('--axis');
    const axisCommon: uPlot.Axis = {
      stroke: ink2,
      grid: { stroke: grid, width: 1 },
      ticks: { stroke: axis, width: 1, size: 4 },
      font: '11px system-ui, sans-serif',
    };
    const opts: uPlot.Options = {
      width: el.clientWidth,
      height: el.clientHeight,
      padding: [8, 12, 0, 0],
      legend: { show: false },
      cursor: {
        sync: { key: 'trip' },
        drag: { x: false, y: false },
        points: { size: 8, width: 2, stroke: css('--surface-1'), fill: accent },
        y: false,
      },
      scales: { x: { time: true }, y: { range } },
      series: [
        {},
        { label, stroke: accent, width: 2, fill: dark ? 'rgba(51,140,237,0.10)' : 'rgba(37,125,224,0.08)', points: { show: false }, spanGaps: false },
      ],
      axes: [
        { ...axisCommon, space: 70 },
        { ...axisCommon, size: 44, values: (_u, vals) => vals.map((v) => Math.round(v).toLocaleString()), label: unit, labelSize: 14, labelFont: '11px system-ui' },
      ],
      plugins: [tooltipPlugin(unit, digits), playheadPlugin()],
      hooks: {
        setCursor: [
          (u) => {
            if (u !== charts[0]) return;
            const i = u.cursor.idx;
            const t = i == null || (u.cursor.left ?? -1) < 0 ? null : u.data[0][i] * 1000;
            if (t !== app.hoverTime) {
              fromChart = true;
              app.hoverTime = t;
            }
          },
        ],
      },
    };
    return new uPlot(opts, ys as uPlot.AlignedData, el);
  }

  function build() {
    charts.forEach((c) => c.destroy());
    charts = [];
    if (!speedEl) return;
    const u = app.units;
    charts.push(make(speedEl, 'Speed', speedUnit(u), series((i) => (trip.points[i].speed === undefined ? undefined : convSpeed(trip.points[i].speed!, u))), 0));
    if (hasAlt && altEl) {
      charts.push(make(altEl, 'Altitude', altUnit(u), series((i) => (trip.points[i].alt === undefined ? undefined : convAlt(trip.points[i].alt!, u))), 0, padded));
    }
  }

  // rebuild on trip / units / theme change
  $effect(() => {
    void trip;
    void app.units;
    void dark;
    void hasAlt;
    // wait a frame so CSS variables for the new theme are applied
    requestAnimationFrame(build);
  });

  // follow hover from the map
  $effect(() => {
    const t = app.hoverTime;
    if (fromChart) {
      fromChart = false;
      return;
    }
    const c = charts[0];
    if (!c) return;
    if (t === null) {
      c.setCursor({ left: -10, top: -10 });
      return;
    }
    c.setCursor({ left: c.valToPos(t / 1000, 'x'), top: 10 });
  });

  // repaint the playhead
  $effect(() => {
    void playback.time;
    for (const c of charts) c.redraw(false, false);
  });

  const ro = new ResizeObserver(() => {
    for (const [c, el] of [[charts[0], speedEl], [charts[1], altEl]] as const) {
      if (c && el) c.setSize({ width: el.clientWidth, height: el.clientHeight });
    }
  });
  $effect(() => {
    if (speedEl) ro.observe(speedEl);
    if (altEl) ro.observe(altEl);
    return () => ro.disconnect();
  });

  onDestroy(() => charts.forEach((c) => c.destroy()));
</script>

<div class="charts" class:single={!hasAlt}>
  <figure>
    <figcaption>Speed</figcaption>
    <div class="plot" bind:this={speedEl}></div>
  </figure>
  {#if hasAlt}
    <figure>
      <figcaption>Altitude <span>(GPS, approximate)</span></figcaption>
      <div class="plot" bind:this={altEl}></div>
    </figure>
  {/if}
</div>

<style>
  .charts {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 12px;
    height: 100%;
    padding: 10px 12px 8px;
  }
  .charts.single {
    grid-template-columns: 1fr;
  }
  @media (max-width: 900px) {
    .charts {
      grid-template-columns: 1fr;
      grid-auto-rows: 160px;
      height: auto;
    }
  }
  figure {
    margin: 0;
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
  }
  figcaption {
    font-size: 12px;
    font-weight: 600;
    margin-bottom: 2px;
  }
  figcaption span {
    font-weight: 400;
    color: var(--ink-2);
  }
  .plot {
    flex: 1;
    min-height: 0;
    position: relative;
  }
  .plot :global(.u-tip) {
    position: absolute;
    top: 4px;
    pointer-events: none;
    background: var(--surface-1);
    border: 1px solid var(--border);
    box-shadow: var(--shadow);
    border-radius: 6px;
    padding: 4px 8px;
    font-size: 12px;
    white-space: nowrap;
    z-index: 5;
  }
  .plot :global(.u-tip-time) {
    color: var(--ink-2);
    font-size: 11px;
  }
  .plot :global(.u-tip-val) {
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }
  .plot :global(.u-cursor-x) {
    border-right: 1px solid var(--ink-3) !important;
  }
</style>
