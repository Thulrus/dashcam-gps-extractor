/** Small worker pool that decodes files in parallel. */
import type { ExtractResult } from './gps/types';
import type { WorkerRequest, WorkerResponse } from './extract.worker';
import ExtractWorker from './extract.worker?worker';

interface Job {
  id: number;
  file: File;
  onProgress: (f: number) => void;
  resolve: (r: ExtractResult) => void;
  reject: (e: Error) => void;
}

export class ExtractPool {
  private workers: Worker[] = [];
  private idle: Worker[] = [];
  private queue: Job[] = [];
  private running = new Map<number, Job>();
  private nextId = 1;

  constructor(size = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1))) {
    for (let i = 0; i < size; i++) {
      const w = new ExtractWorker();
      w.onmessage = (e: MessageEvent<WorkerResponse>) => this.onMessage(w, e.data);
      this.workers.push(w);
      this.idle.push(w);
    }
  }

  extract(file: File, onProgress: (f: number) => void, gpsQuadrant?: string): Promise<ExtractResult> {
    return new Promise((resolve, reject) => {
      const job: Job & { gpsQuadrant?: string } = { id: this.nextId++, file, onProgress, resolve, reject, gpsQuadrant };
      this.queue.push(job);
      this.pump();
    });
  }

  private pump() {
    while (this.idle.length && this.queue.length) {
      const w = this.idle.pop()!;
      const job = this.queue.shift()! as Job & { gpsQuadrant?: string };
      this.running.set(job.id, job);
      w.postMessage({ id: job.id, file: job.file, gpsQuadrant: job.gpsQuadrant } satisfies WorkerRequest);
    }
  }

  private onMessage(w: Worker, msg: WorkerResponse) {
    const job = this.running.get(msg.id);
    if (!job) return;
    if (msg.type === 'progress') {
      job.onProgress(msg.fraction);
      return;
    }
    this.running.delete(msg.id);
    this.idle.push(w);
    if (msg.type === 'done') job.resolve(msg.result);
    else job.reject(new Error(msg.message));
    this.pump();
  }

  /** Drop queued jobs (running ones finish but are ignored by the caller). */
  clear() {
    for (const j of this.queue) j.reject(new DOMException('Cancelled', 'AbortError') as unknown as Error);
    this.queue = [];
  }

  destroy() {
    this.clear();
    this.workers.forEach((w) => w.terminate());
  }
}
