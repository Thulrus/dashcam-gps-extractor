/**
 * "Try it with sample footage": generated demo clips served with the site
 * (public/sample, made by scripts/demo/make-footage.ts). They're downloaded
 * from this site like any other page asset and then loaded exactly as if the
 * user had dropped them in. A made-up drive, not anyone's real footage.
 */
import { app } from './state.svelte';

interface Manifest {
  files: { name: string; size: number }[];
}

const base = () => new URL('sample/', document.baseURI);

class SampleLoader {
  /** Total download size in bytes, once the manifest is known (0 = unavailable). */
  bytes = $state(0);
  loading = $state(false);
  /** 0..1 while downloading */
  progress = $state(0);
  error = $state('');

  private manifest: Promise<Manifest | null> | null = null;

  /** Fetch the file list (small); resolves to null if there is no sample. */
  probe() {
    this.manifest ??= fetch(new URL('files.json', base()))
      .then((r) => (r.ok ? (r.json() as Promise<Manifest>) : null))
      .then((m) => {
        if (m?.files.length) this.bytes = m.files.reduce((n, f) => n + f.size, 0);
        return m?.files.length ? m : null;
      })
      .catch(() => null);
    return this.manifest;
  }

  async load() {
    if (this.loading) return;
    this.loading = true;
    this.progress = 0;
    this.error = '';
    try {
      const m = await this.probe();
      if (!m) throw new Error('Sample footage is not available.');
      let done = 0;
      const files: File[] = new Array(m.files.length);
      // a few downloads at a time
      let next = 0;
      const worker = async () => {
        while (next < m.files.length) {
          const i = next++;
          const { name, size } = m.files[i];
          const res = await fetch(new URL(name, base()));
          if (!res.ok) throw new Error(`Couldn't download ${name} (${res.status}).`);
          files[i] = new File([await res.blob()], name, { type: 'video/mp2t' });
          done += size;
          this.progress = done / this.bytes;
        }
      };
      await Promise.all(Array.from({ length: 4 }, worker));
      app.reset();
      app.addFiles(files.map((file) => ({ file, path: `sample/${file.name}` })));
      app.sample = true;
      this.openFirstTrip();
    } catch (e) {
      this.error = (e as Error).message;
    } finally {
      this.loading = false;
    }
  }

  /** Once decoding finishes, open the first trip so the video shows right away. */
  private openFirstTrip() {
    let idle = 0;
    const check = () => {
      if (!app.sample || app.selected !== null) return; // the user moved on
      // trips are rebuilt 250 ms after the last file finishes, so wait for that
      idle = !app.busy && app.trips.length ? idle + 1 : 0;
      if (idle < 3) return void setTimeout(check, 200);
      app.select(app.trips[0].id);
    };
    setTimeout(check, 200);
  }
}

export const sample = new SampleLoader();
