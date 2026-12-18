// Analysis Web Worker: 64×36 pixels → FrameColor. The main thread only downscales the frame and waits for the reply.
import { analyze, type FrameColor } from './analyze.ts';

export interface AnalyzeRequest {
  id: number;
  frameId: number;
  rgba: Uint8ClampedArray;
  w: number;
  h: number;
}

export interface AnalyzeResponse {
  id: number;
  color: FrameColor;
}

// the webworker lib is not enabled in tsconfig: the worker scope is typed with only what is needed here
const scope = self as unknown as { onmessage: ((e: MessageEvent<AnalyzeRequest>) => void) | null; postMessage(message: AnalyzeResponse): void };

scope.onmessage = (e) => {
  const { id, frameId, rgba, w, h } = e.data;
  scope.postMessage({ id, color: analyze(frameId, rgba, w, h) });
};
