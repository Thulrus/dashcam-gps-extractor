declare module 'mux.js' {
  interface TransmuxerOptions {
    keepOriginalTimestamps?: boolean;
    remux?: boolean;
    baseMediaDecodeTime?: number;
  }
  class Transmuxer {
    constructor(options?: TransmuxerOptions);
    on(event: 'data', cb: (segment: { initSegment: Uint8Array; data: Uint8Array }) => void): void;
    on(event: string, cb: (...args: unknown[]) => void): void;
    push(bytes: Uint8Array): void;
    flush(): void;
    reset(): void;
  }
  const muxjs: {
    mp4: {
      Transmuxer: typeof Transmuxer;
      probe: { tracks(init: Uint8Array): { codec: string; type: string }[] };
    };
  };
  export default muxjs;
}
