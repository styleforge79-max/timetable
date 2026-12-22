import {
  generateTimetable,
  type GenerateInput,
  type GenerateResult,
} from "./scheduler";

self.onmessage = (e: MessageEvent<GenerateInput>) => {
  try {
    const result: GenerateResult = generateTimetable(e.data);
    self.postMessage({ ok: true, result });
  } catch (err) {
    self.postMessage({
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
};
