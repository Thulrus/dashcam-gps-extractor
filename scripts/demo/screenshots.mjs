/**
 * Screenshots for the README and the share image, taken from the synthetic demo
 * footage (never real footage).
 *
 *   node scripts/demo/make-footage.ts            # public/sample
 *   npm run build && npx vite preview --port 4789
 *   npm i --no-save playwright && node scripts/demo/screenshots.mjs

 * It loads the footage through the landing page's "Try it with sample footage"
 * button, so it also checks that the button works.
 *
 * Uses Google Chrome rather than Playwright's Chromium, which can't play H.264.
 * Set CHROME=/path/to/chrome if it isn't found.
 */
import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const OUT = resolve(process.argv[2] ?? 'public/screenshots');
const URL = process.env.URL ?? 'http://localhost:4789/';

const browser = await chromium.launch({
  ...(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' }),
  args: ['--autoplay-policy=no-user-gesture-required', '--hide-scrollbars'],
});

async function open({ width = 1440, height = 900, theme = 'light', scale = 1.5 } = {}) {
  const page = await browser.newPage({
    viewport: { width, height },
    deviceScaleFactor: scale,
    timezoneId: 'America/Los_Angeles',
    locale: 'en-US',
  });
  await page.goto(URL);
  await page.locator('[aria-label="Theme"] button[aria-label="' + (theme === 'dark' ? 'Dark' : 'Light') + '"]').click().catch(() => {});
  return page;
}

/** Load the sample footage; the first trip opens by itself. */
async function load(page) {
  await page.getByRole('button', { name: 'Try it with sample footage' }).click();
  await page.getByRole('button', { name: /All trips/ }).waitFor({ timeout: 60_000 });
  await page.waitForTimeout(2500); // map tiles
}

/** Move the playhead `seconds` into the open trip. */
async function seek(page, seconds) {
  for (let i = 0; i < Math.round(seconds / 30); i++) await page.keyboard.press('Shift+ArrowRight');
  await page.waitForTimeout(3500); // video segment + tiles
}

// 1. Trip list: a whole SD card becomes trips
{
  const page = await open();
  await load(page);
  await page.getByRole('button', { name: /All trips/ }).click();
  await page.waitForTimeout(2500);
  await page.screenshot({ path: `${OUT}/trips.png` });
  await page.close();
}

// 2. A trip: map, synced video, charts, live readout (on the bridge)
{
  const page = await open();
  await load(page);
  await seek(page, 120);
  await page.screenshot({ path: `${OUT}/trip.png` });
  // 3. Saving an event around the playhead
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.waitForTimeout(1200);
  await page.screenshot({ path: `${OUT}/save-event.png` });
  await page.close();
}

// 4. Dark theme, rear camera, following the car
{
  const page = await open({ theme: 'dark' });
  await load(page);
  await seek(page, 300);
  await page.getByRole('button', { name: 'Rear', exact: true }).click();
  await page.getByRole('button', { name: 'Follow' }).click();
  await page.waitForTimeout(3500);
  await page.screenshot({ path: `${OUT}/dark.png` });
  await page.close();
}

// 5. Share image for link previews (1200×630): a title card around the trip view
{
  const shot = readFileSync(`${OUT}/trip.png`).toString('base64');
  const logo = readFileSync(resolve(import.meta.dirname, '../../public/favicon.svg'), 'utf8');
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
  await page.setContent(`<!doctype html><style>
    body { margin: 0; width: 1200px; height: 630px; overflow: hidden; font-family: 'Noto Sans', system-ui, sans-serif;
      background: radial-gradient(circle at 20% 10%, #1d4f8f, #0d1b2e 70%); color: #fff; position: relative; }
    .text { position: absolute; left: 64px; top: 70px; width: 440px; }
    .brand { display: flex; align-items: center; gap: 14px; font-size: 24px; font-weight: 600; opacity: .95; }
    .brand svg { width: 48px; height: 48px; }
    h1 { font-size: 54px; line-height: 1.08; margin: 40px 0 22px; letter-spacing: -0.5px; }
    p { font-size: 23px; line-height: 1.4; margin: 0; color: #c9d8ec; }
    .chips { position: absolute; left: 64px; bottom: 64px; display: flex; gap: 10px; }
    .chips span { font-size: 18px; font-weight: 600; padding: 8px 16px; border-radius: 999px; background: #ffffff1a; border: 1px solid #ffffff33; }
    .shot { position: absolute; left: 540px; right: 0; top: 64px; height: 520px; overflow: hidden;
      border-radius: 14px 0 0 14px; box-shadow: 0 24px 60px #0009, 0 0 0 1px #ffffff22; }
    /* crop off the sidebar so the map and video both show */
    .shot img { position: absolute; left: -215px; top: 0; width: 915px; }
  </style>
  <div class="text">
    <div class="brand">${logo} Dashcam GPS Extractor</div>
    <h1>See where your dashcam has been.</h1>
    <p>Pull the hidden GPS track out of your dashcam videos. Map, synced video, GPX and KML export.</p>
  </div>
  <div class="chips"><span>Free</span><span>Private</span><span>Runs in your browser</span></div>
  <div class="shot"><img src="data:image/png;base64,${shot}"></div>`);
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${OUT}/../og-image.png` });
  await page.close();
}

await browser.close();
