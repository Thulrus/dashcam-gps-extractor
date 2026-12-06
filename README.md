# Dashcam GPS Extractor

**See where your dashcam has been, and find the moment you need.** Drop in your dashcam videos to
pull out the GPS track hidden inside them. You get the route on a map next to the video, speed and
altitude charts, and exports of both the track and the footage.

**[Open the app →](https://thulrus.github.io/dashcam-gps-extractor/)**

- **Private:** everything runs in your browser. Your videos are never uploaded anywhere.
- **Fast:** it reads only the small metadata blocks, so a 10 GB SD card takes seconds.
- **Handles a whole SD card:** drop the folder in. Clips become trips, and front/rear camera duplicates are merged.
- **Watch alongside the map:** the video plays in sync with the GPS. Click anywhere on the route,
  the timeline or a chart and the video jumps there, across clip boundaries, front or rear camera.
  The file name and position are always shown, so you know which clip you're looking at.
- **Save an event:** mark a stretch (say 30 s around the moment) and save it as one MP4 or the
  original `.ts`, even when it spans several clips. Nothing is re-encoded, so there's no quality loss.
  The GPS track for that stretch can come along as a GPX.
- **Replay trips:** play a drive back (map only at up to 120×, or with video at up to 8×), scrub
  through it, and follow the car on the map with a live readout of speed, heading, altitude and distance.
- **Exports:** GPX (Strava, Garmin…), KML (Google Earth), GeoJSON, CSV.

### Finding an event

1. Drop in the SD card folder and pick the trip.
2. Click the place on the map where it happened (or drag the timeline). The video jumps there.
3. Press play or nudge with the arrow keys until you find the moment.
4. Click **Save event**, pick a range (±15 s around the playhead is the default) and save.

Video playback needs a browser that supports Media Source Extensions with H.264 (Chrome, Edge,
Firefox, Safari on Mac and iPad, iPhone with iOS 17.1+). H.265 footage plays where the browser
and hardware can decode it; otherwise you can still save clips and events and open them in VLC.

### Keyboard shortcuts (while a trip is open)

| Key | Action |
| --- | --- |
| <kbd>Space</kbd> | Play / pause |
| <kbd>←</kbd> <kbd>→</kbd> | Step 5 s (<kbd>Shift</kbd>: 30 s, <kbd>Alt</kbd>: one GPS point) |
| <kbd>Home</kbd> <kbd>End</kbd> | Jump to the start / end |
| Click the video | Play / pause |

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
| LigoGPS (encrypted, plain-text, JSON and cipher variants) | Many budget 4K dashcams: CoolCrazy, Redtiger, Rexing, Kenwood, BlueSkySea, Yada, GKU, and lots of unbranded or rebranded models | `.ts`, `.m2ts`, `.mp4`, `.mov` |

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

### How video works

Browsers can't play MPEG-TS directly. `src/lib/video/tsplayer.ts` reads a window of the file
around the playhead, repackages it as fragmented MP4 with [mux.js](https://github.com/videojs/mux.js)
and feeds it to the `<video>` element through Media Source Extensions. Reads are cut at keyframes,
so every segment can be decoded on its own. Each file is placed on the GPS timeline using the
video timestamps of the GPS records inside it (`src/lib/clips.ts`), which lines video and map up to
within a frame. "Save event" (`src/lib/video/export.ts`) finds the byte range for the chosen times
and either copies it or repackages it as MP4.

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
