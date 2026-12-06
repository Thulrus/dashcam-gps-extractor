/** Export trips as GPX, KML, GeoJSON or CSV. */
import type { Trip } from './trips';

export type ExportFormat = 'gpx' | 'kml' | 'geojson' | 'csv';

export const FORMATS: { id: ExportFormat; label: string; hint: string; mime: string }[] = [
  { id: 'gpx', label: 'GPX', hint: 'Strava, Garmin, most mapping apps', mime: 'application/gpx+xml' },
  { id: 'kml', label: 'KML', hint: 'Google Earth, Google My Maps', mime: 'application/vnd.google-earth.kml+xml' },
  { id: 'geojson', label: 'GeoJSON', hint: 'GIS tools, web maps, developers', mime: 'application/geo+json' },
  { id: 'csv', label: 'CSV', hint: 'Excel, Google Sheets', mime: 'text/csv' },
];

const xml = (s: string) => s.replace(/[<>&'"]/g, (c) => `&${{ '<': 'lt', '>': 'gt', '&': 'amp', "'": 'apos', '"': 'quot' }[c]};`);
const iso = (t: number) => new Date(t).toISOString().replace('.000Z', 'Z');
const num = (v: number | undefined, d: number) => (v === undefined || !Number.isFinite(v) ? '' : v.toFixed(d));

export function tripName(t: Trip): string {
  const d = new Date(t.start);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `Drive ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}.${pad(d.getMinutes())}`;
}

export function toGpx(trips: Trip[]): string {
  const trks = trips
    .map((t) => {
      const pts = t.points
        .map((p) => {
          const ext: string[] = [];
          if (p.speed !== undefined) ext.push(`<speed>${num(p.speed / 3.6, 3)}</speed>`);
          if (p.heading !== undefined) ext.push(`<course>${num(p.heading, 1)}</course>`);
          return (
            `      <trkpt lat="${p.lat.toFixed(7)}" lon="${p.lon.toFixed(7)}">` +
            (p.alt !== undefined ? `<ele>${num(p.alt, 1)}</ele>` : '') +
            `<time>${iso(p.time)}</time>` +
            (ext.length ? `<extensions><gpxtpx:TrackPointExtension>${ext.join('')}</gpxtpx:TrackPointExtension></extensions>` : '') +
            `</trkpt>`
          );
        })
        .join('\n');
      return `  <trk>\n    <name>${xml(tripName(t))}</name>\n    <trkseg>\n${pts}\n    </trkseg>\n  </trk>`;
    })
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Dashcam GPS Extractor" xmlns="http://www.topografix.com/GPX/1/1"
  xmlns:gpxtpx="http://www.garmin.com/xmlschemas/TrackPointExtension/v2"
  xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
  xsi:schemaLocation="http://www.topografix.com/GPX/1/1 http://www.topografix.com/GPX/1/1/gpx.xsd">
${trks}
</gpx>
`;
}

export function toKml(trips: Trip[]): string {
  const marks = trips
    .map((t) => {
      const when = t.points.map((p) => `        <when>${iso(p.time)}</when>`).join('\n');
      const coords = t.points
        .map((p) => `        <gx:coord>${p.lon.toFixed(7)} ${p.lat.toFixed(7)} ${num(p.alt ?? 0, 1)}</gx:coord>`)
        .join('\n');
      return `    <Placemark>
      <name>${xml(tripName(t))}</name>
      <styleUrl>#track</styleUrl>
      <gx:Track>
        <altitudeMode>clampToGround</altitudeMode>
${when}
${coords}
      </gx:Track>
    </Placemark>`;
    })
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2" xmlns:gx="http://www.google.com/kml/ext/2.2">
  <Document>
    <name>Dashcam GPS</name>
    <Style id="track"><LineStyle><color>ffe07d25</color><width>4</width></LineStyle></Style>
${marks}
  </Document>
</kml>
`;
}

export function toGeoJson(trips: Trip[]): string {
  return JSON.stringify(
    {
      type: 'FeatureCollection',
      features: trips.map((t) => ({
        type: 'Feature',
        properties: {
          name: tripName(t),
          start: iso(t.start),
          end: iso(t.end),
          distance_m: Math.round(t.distance),
          coordTimes: t.points.map((p) => iso(p.time)),
          speeds_kmh: t.points.map((p) => (p.speed === undefined ? null : +p.speed.toFixed(2))),
        },
        geometry: {
          type: 'LineString',
          coordinates: t.points.map((p) =>
            p.alt === undefined ? [+p.lon.toFixed(7), +p.lat.toFixed(7)] : [+p.lon.toFixed(7), +p.lat.toFixed(7), +p.alt.toFixed(1)],
          ),
        },
      })),
    },
    null,
    1,
  );
}

export function toCsv(trips: Trip[], fileNames: string[]): string {
  const rows = ['trip,time_utc,latitude,longitude,speed_kmh,heading_deg,altitude_m,accel_x,accel_y,accel_z,source_file'];
  trips.forEach((t, i) => {
    for (const p of t.points) {
      const name = fileNames[p.file] ?? '';
      rows.push(
        [
          i + 1,
          iso(p.time),
          p.lat.toFixed(7),
          p.lon.toFixed(7),
          num(p.speed, 2),
          num(p.heading, 1),
          num(p.alt, 1),
          num(p.accel?.[0], 3),
          num(p.accel?.[1], 3),
          num(p.accel?.[2], 3),
          /[",\n]/.test(name) ? `"${name.replace(/"/g, '""')}"` : name,
        ].join(','),
      );
    }
  });
  return rows.join('\n') + '\n';
}

export function exportTrips(trips: Trip[], format: ExportFormat, fileNames: string[]): Blob {
  const f = FORMATS.find((x) => x.id === format)!;
  const text =
    format === 'gpx' ? toGpx(trips) : format === 'kml' ? toKml(trips) : format === 'geojson' ? toGeoJson(trips) : toCsv(trips, fileNames);
  return new Blob([text], { type: f.mime });
}

export function download(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
