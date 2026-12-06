/// <reference lib="webworker" />
import { extractFile } from './gps/extract';

export interface WorkerRequest {
  id: number;
  file: File;
  gpsQuadrant?: string;
}

export type WorkerResponse =
  | { id: number; type: 'progress'; fraction: number }
  | { id: number; type: 'done'; result: Awaited<ReturnType<typeof extractFile>> }
  | { id: number; type: 'error'; message: string };

self.onmessage = async (e: MessageEvent<WorkerRequest>) => {
  const { id, file, gpsQuadrant } = e.data;
  let last = 0;
  try {
    const result = await extractFile(file, {
      gpsQuadrant,
      onProgress: (fraction) => {
        if (fraction - last >= 0.05 || fraction === 1) {
          last = fraction;
          postMessage({ id, type: 'progress', fraction } satisfies WorkerResponse);
        }
      },
    });
    postMessage({ id, type: 'done', result } satisfies WorkerResponse);
  } catch (err) {
    postMessage({ id, type: 'error', message: err instanceof Error ? err.message : String(err) } satisfies WorkerResponse);
  }
};
