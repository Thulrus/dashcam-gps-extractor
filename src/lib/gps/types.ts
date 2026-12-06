/** One GPS fix decoded from a video file. */
export interface GpsPoint {
  /** UTC time in milliseconds since the epoch (NaN if the record had no usable time). */
  time: number;
  lat: number;
  lon: number;
  /** Ground speed in km/h. */
  speed?: number;
  /** Course over ground, degrees clockwise from true north. */
  heading?: number;
  /** Altitude in metres. */
  alt?: number;
  /** Raw accelerometer / G-sensor reading, units vary by camera. */
  accel?: [number, number, number];
  /** Seconds into the video file where this fix was recorded, if known. */
  videoTime?: number;
}

/** Result of decoding one file. */
export interface ExtractResult {
  points: GpsPoint[];
  /** Human readable names of the metadata formats found, e.g. "LigoGPS". */
  formats: string[];
  /** Container type that was detected. */
  container: 'mpeg-ts' | 'mp4' | 'unknown';
  warnings: string[];
  /** Video duration in seconds, if the container told us. */
  duration?: number;
}

/** Options that change how ambiguous data is interpreted. */
export interface ExtractOptions {
  /**
   * Hemisphere to assume when a format can't tell (only used by the
   * LigoGPS substitution-cipher variant). e.g. "NW" for North America.
   */
  gpsQuadrant?: string;
  /** Called with a 0..1 fraction while reading. */
  onProgress?: (fraction: number) => void;
  /** Abort reading early. */
  signal?: AbortSignal;
}

/** Shared mutable state while decoding one file. */
export interface DecodeContext {
  points: GpsPoint[];
  formats: Set<string>;
  warnings: Set<string>;
  options: ExtractOptions;
  /** Per-format scratch state (e.g. a cipher that is learned across records). */
  state: Record<string, unknown>;
}

export function newContext(options: ExtractOptions = {}): DecodeContext {
  return { points: [], formats: new Set(), warnings: new Set(), options, state: {} };
}
