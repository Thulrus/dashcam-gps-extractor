# Dashcam GPS Extractor

**See where your dashcam has been.** Drop in your dashcam videos to pull out the GPS track hidden
inside them. You get the route on a map, speed and altitude charts, and an export as GPX, KML,
GeoJSON or CSV.

**[Open the app →](https://thulrus.github.io/dashcam-gps-extractor/)**

- **Private:** everything runs in your browser. Your videos are never uploaded anywhere.
- **Fast:** it reads only the small metadata blocks, so a 10 GB SD card takes seconds.
- **Handles a whole SD card:** drop the folder in. Clips become trips, and front/rear camera duplicates are merged.
- **Replay trips:** play a drive back at 1–120× speed, scrub through it, and follow the car on the map
  with a live readout of speed, heading, altitude and distance.
- **Exports:** GPX (Strava, Garmin…), KML (Google Earth), GeoJSON, CSV.

### Keyboard shortcuts (while a trip is open)

| Key | Action |
| --- | --- |
| <kbd>Space</kbd> | Play / pause |
| <kbd>←</kbd> <kbd>→</kbd> | Step 5 s (<kbd>Shift</kbd>: 30 s, <kbd>Alt</kbd>: one GPS point) |
| <kbd>Home</kbd> <kbd>End</kbd> | Jump to the start / end |

## Privacy

Your video files never leave your device. The browser reads them from disk, and they are decoded
locally in Web Workers. The site is static (GitHub Pages), so there is no server to upload to, and
it uses no analytics, cookies or accounts.

The only network traffic is map tiles from [OpenFreeMap](https://openfreemap.org). Like any web map,
the tile server can see which area is being viewed. The production build ships a
Content-Security-Policy that limits connections to the site itself and the tile server, so a bug or
compromised dependency couldn't send your data anywhere else. You can confirm this in your browser's
developer tools.

## Supported cameras

| Format | Cameras | Files |
| --- | --- | --- |
| LigoGPS (encrypted, plain-text, JSON and cipher variants) | Many budget 4K dashcams: Redtiger, Rexing, Kenwood, BlueSkySea, Yada, GKU, and lots of unbranded or rebranded models | `.ts`, `.m2ts`, `.mp4`, `.mov` |

More formats are on the way. If your camera records GPS but doesn't work here, please
[open an issue](https://github.com/Thulrus/dashcam-gps-extractor/issues/new?template=camera.yml).
**Don't attach your videos**: they contain your location history.

## Development

```sh
npm install
npm run dev        # local dev server
npm test           # unit tests (synthetic fixtures; no real footage needed)
npm run check      # type-check
npm run build      # production build in dist/
```

### How decoding works

`src/lib/gps/` is a self-contained, dependency-free decoding library:

- `containers/`: a streaming MPEG-TS demuxer and an MP4/QuickTime atom walker. They read the
  file in chunks through a `ByteSource`, so multi-GB files never sit in memory.
- `decoders/`: one module per metadata format.
- `extract.ts`: detects the container and sends metadata blocks to the right decoder.

In the app, decoding runs in a pool of Web Workers (`src/lib/pool.ts`).

### Tests

Test videos are **generated** (`test/fixtures/builders.ts`): the builders encode made-up drives in
each hemisphere into each container and format variant. Each decoder is checked against that
known truth and, when a recent ExifTool (≥ 13.50) is installed, against ExifTool's output for the
same file.

If you have real footage, you can also compare every file in a folder against ExifTool:

```sh
DASHCAM_DIR=/path/to/your/videos npx vitest run test/exiftool-compare.test.ts
```

Never commit real footage or tracks to this repo. The `.gitignore` is an allowlist to help with that.

## Credits and license

The metadata decoders are ported from [ExifTool](https://exiftool.org) by Phil Harvey, the
reference for reverse-engineered dashcam formats. ExifTool is free software under the same terms
as Perl itself (GPL or Artistic License), and this port is distributed under the
**GNU GPL v3 or later**. See [LICENSE](LICENSE).

Maps © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, tiles by
[OpenFreeMap](https://openfreemap.org), rendered with [MapLibre GL JS](https://maplibre.org).
Charts by [uPlot](https://github.com/leeoniya/uPlot).
