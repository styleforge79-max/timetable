import {
  generateTimetable,
  type GenerateInput,
  type GenerateResult,
} from "./scheduler";

export function generateTimetableAsync(
  input: GenerateInput,
): Promise<GenerateResult> {
  return new Promise((resolve, reject) => {
    try {
      const worker = new Worker(
        new URL("./scheduler.worker.ts", import.meta.url),
        {
          type: "module",
        },
      );

      worker.onmessage = (
        e: MessageEvent<
          { ok: true; result: GenerateResult } | { ok: false; error: string }
        >,
      ) => {
        worker.terminate();
        if (e.data.ok) resolve(e.data.result);
        else reject(new Error(e.data.error));
      };

      worker.onerror = (err) => {
        worker.terminate();
        reject(new Error(err.message || "Timetable worker failed."));
      };

      worker.postMessage(input);
    } catch {
      // Fallback if Web Worker is unavailable
      setTimeout(() => {
        try {
          resolve(generateTimetable(input));
        } catch (err) {
          reject(err);
        }
      }, 50);
    }
  });
}
