/// <reference lib="webworker" />
import { generate } from './pipeline';
import type { Project } from '../model/types';

self.onmessage = (e: MessageEvent<{ id: number; project: Project }>) => {
  const { id, project } = e.data;
  try {
    let last = 0;
    const result = generate(project, (done, total) => {
      const now = Date.now();
      if (now - last > 80 || done === total) {
        last = now;
        (self as unknown as Worker).postMessage({ id, progress: done / total });
      }
    });
    (self as unknown as Worker).postMessage({ id, result });
  } catch (err) {
    (self as unknown as Worker).postMessage({ id, error: String((err as Error)?.stack ?? err) });
  }
};
