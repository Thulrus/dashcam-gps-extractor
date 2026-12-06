export const REPO_URL = 'https://github.com/Thulrus/dashcam-gps-extractor';

/** Shown on the landing page. Keep in sync with the decoders in src/lib/gps/decoders. */
export const SUPPORTED: { format: string; brands: string }[] = [
  {
    format: 'LigoGPS (.ts, .mp4)',
    brands: 'Many budget 4K dashcams: CoolCrazy, Redtiger, Rexing, Kenwood, BlueSkySea, Yada, GKU, and lots of unbranded or rebranded models',
  },
];
