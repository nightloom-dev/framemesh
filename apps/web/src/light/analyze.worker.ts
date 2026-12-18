// Воркер анализа: пиксели 64×36 → FrameColor. Главный поток только уменьшает кадр и ждёт ответ.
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

// lib webworker в tsconfig не подключена: область воркера описана только тем, что здесь нужно
const scope = self as unknown as { onmessage: ((e: MessageEvent<AnalyzeRequest>) => void) | null; postMessage(message: AnalyzeResponse): void };

scope.onmessage = (e) => {
  const { id, frameId, rgba, w, h } = e.data;
  scope.postMessage({ id, color: analyze(frameId, rgba, w, h) });
};
