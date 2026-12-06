import { ExtractPool } from './pool';
import { buildClips, type Clip, type FileTiming } from './clips';
import { buildTrips, type TrackPoint, type Trip } from './trips';
import { defaultUnits, type UnitSystem } from './units';

export const VIDEO_EXT = /\.(ts|mts|m2ts|mp4|mov|m4v|3gp|avi)$/i;

export type FileStatus = 'queued' | 'reading' | 'done' | 'nogps' | 'error';

export interface LoadedFile {
  name: string;
  /** Folder-relative path when a folder was dropped. */
  path: string;
  size: number;
  status: FileStatus;
  progress: number;
  pointCount: number;
  formats: string[];
  warnings: string[];
  error?: string;
  container?: string;
  /** Video length in seconds, if known. */
  duration?: number;
}

const UNITS_KEY = 'dgps.units';
const THEME_KEY = 'dgps.theme';
export type Theme = 'system' | 'light' | 'dark';

class AppState {
  files = $state<LoadedFile[]>([]);
  trips = $state.raw<Trip[]>([]);
  /** Every video file placed on the GPS timeline. */
  clips = $state.raw<Clip[]>([]);
  /** Selected trip id, or null for "all trips". */
  selected = $state<number | null>(null);
  /** Time under the cursor in the charts or map (ms). */
  hoverTime = $state<number | null>(null);
  units = $state<UnitSystem>((localStorage.getItem(UNITS_KEY) as UnitSystem) || defaultUnits());
  theme = $state<Theme>((localStorage.getItem(THEME_KEY) as Theme) || 'system');
  /** The loaded files are the built-in sample footage. */
  sample = $state(false);
  /** Bumped whenever the map should re-fit to the current selection. */
  fitToken = $state(0);

  private points: TrackPoint[][] = [];
  private timings: (FileTiming | undefined)[] = [];
  /** The File objects themselves (kept out of reactive state). */
  private blobs: File[] = [];
  private pool: ExtractPool | null = null;
  private rebuildTimer: ReturnType<typeof setTimeout> | null = null;
  private generation = 0;

  get busy() {
    return this.files.some((f) => f.status === 'queued' || f.status === 'reading');
  }
  get doneCount() {
    return this.files.filter((f) => f.status !== 'queued' && f.status !== 'reading').length;
  }
  get overallProgress() {
    if (!this.files.length) return 0;
    return this.files.reduce((n, f) => n + (f.status === 'queued' ? 0 : f.status === 'reading' ? f.progress : 1), 0) / this.files.length;
  }
  /** The trip being explored: the selected one, or the only one. */
  get activeTrip(): Trip | undefined {
    if (this.selected !== null) return this.trips.find((t) => t.id === this.selected);
    return this.trips.length === 1 ? this.trips[0] : undefined;
  }
  get visibleTrips(): Trip[] {
    return this.selected === null ? this.trips : this.trips.filter((t) => t.id === this.selected);
  }
  /** The original File for a loaded file index. */
  fileAt(i: number): File | undefined {
    return this.blobs[i];
  }
  get fileNames() {
    return this.files.map((f) => f.path || f.name);
  }

  setUnits(u: UnitSystem) {
    this.units = u;
    localStorage.setItem(UNITS_KEY, u);
  }
  setTheme(t: Theme) {
    this.theme = t;
    localStorage.setItem(THEME_KEY, t);
  }

  select(id: number | null) {
    this.selected = id;
    this.hoverTime = null;
    this.fitToken++;
  }

  /** Add files (already filtered to videos) and start decoding. */
  addFiles(entries: { file: File; path: string }[]) {
    const known = new Set(this.files.map((f) => `${f.path}|${f.size}`));
    const fresh = entries
      .filter((e) => VIDEO_EXT.test(e.file.name) && !known.has(`${e.path}|${e.file.size}`))
      .sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true }));
    if (!fresh.length) return 0;
    this.pool ??= new ExtractPool();
    const gen = this.generation;
    for (const { file, path } of fresh) {
      const index = this.files.length;
      this.blobs[index] = file;
      this.files.push({ name: file.name, path, size: file.size, status: 'queued', progress: 0, pointCount: 0, formats: [], warnings: [] });
      const rec = this.files[index];
      this.pool
        .extract(file, (p) => {
          if (gen !== this.generation) return;
          rec.status = 'reading';
          rec.progress = p;
        })
        .then((res) => {
          if (gen !== this.generation) return;
          rec.formats = res.formats;
          rec.warnings = res.warnings;
          rec.pointCount = res.points.length;
          rec.status = res.points.length ? 'done' : 'nogps';
          rec.progress = 1;
          rec.container = res.container;
          rec.duration = res.duration;
          this.points[index] = res.points.map((p) => ({ ...p, file: index }));
          this.timings[index] = { name: file.name, path, points: res.points, duration: res.duration, container: res.container };
          this.scheduleRebuild();
        })
        .catch((err: Error) => {
          if (gen !== this.generation || err.name === 'AbortError') return;
          rec.status = 'error';
          rec.error = err.message;
        });
    }
    return fresh.length;
  }

  private scheduleRebuild() {
    if (this.rebuildTimer) return;
    this.rebuildTimer = setTimeout(() => {
      this.rebuildTimer = null;
      const hadTrips = this.trips.length > 0;
      this.trips = buildTrips(this.points.flat().filter(Boolean));
      this.clips = buildClips(this.timings);
      if (this.selected !== null && !this.trips.some((t) => t.id === this.selected)) this.selected = null;
      if (!hadTrips || !this.busy) this.fitToken++;
    }, 250);
  }

  reset() {
    this.generation++;
    this.pool?.clear();
    this.files = [];
    this.points = [];
    this.timings = [];
    this.blobs = [];
    this.trips = [];
    this.clips = [];
    this.selected = null;
    this.hoverTime = null;
    this.sample = false;
  }
}

export const app = new AppState();

/** Recursively collect files from a drag-and-drop DataTransfer (folders included). */
export async function filesFromDrop(dt: DataTransfer): Promise<{ file: File; path: string }[]> {
  const out: { file: File; path: string }[] = [];
  const entries = [...dt.items].map((i) => i.webkitGetAsEntry?.()).filter((e): e is FileSystemEntry => !!e);
  if (!entries.length) return [...dt.files].map((f) => ({ file: f, path: f.name }));

  const walk = async (entry: FileSystemEntry, prefix: string): Promise<void> => {
    if (entry.isFile) {
      if (!VIDEO_EXT.test(entry.name)) return;
      const file = await new Promise<File>((res, rej) => (entry as FileSystemFileEntry).file(res, rej));
      out.push({ file, path: prefix + entry.name });
    } else if (entry.isDirectory) {
      const reader = (entry as FileSystemDirectoryEntry).createReader();
      // readEntries returns results in batches
      for (;;) {
        const batch = await new Promise<FileSystemEntry[]>((res, rej) => reader.readEntries(res, rej));
        if (!batch.length) break;
        await Promise.all(batch.map((e) => walk(e, `${prefix}${entry.name}/`)));
      }
    }
  };
  await Promise.all(entries.map((e) => walk(e, '')));
  return out;
}

export function filesFromInput(list: FileList | null): { file: File; path: string }[] {
  return [...(list ?? [])].map((f) => ({ file: f, path: f.webkitRelativePath || f.name }));
}
