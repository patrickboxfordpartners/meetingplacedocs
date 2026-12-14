import { LIMITS, type LimitsConfig } from './limits';

export function timeoutError(label: string, maxProcessingMs: number): Error {
  return new Error(
    `${label} exceeded the processing-time limit (${maxProcessingMs / 1000} seconds). ` +
    'Try fewer pages or increase the processing time in Resource limits.'
  );
}

export function checkOutputSize(bytes: Uint8Array, limits: LimitsConfig = LIMITS): void {
  if (bytes.byteLength > limits.maxOutputBytes) {
    throw new Error(
      `The generated PDF exceeds the output-size limit (${limits.maxOutputBytes / (1024 * 1024)} MB). ` +
      'Nothing was downloaded. Try fewer pages or increase the output size in Resource limits.'
    );
  }
}

export class ProcessingBudget {
  private readonly started = performance.now();

  constructor(
    readonly label: string,
    readonly limits: LimitsConfig = LIMITS,
  ) {}

  remaining(): number {
    const remaining = this.limits.maxProcessingMs - (performance.now() - this.started);
    if (remaining <= 0) throw timeoutError(this.label, this.limits.maxProcessingMs);
    return remaining;
  }

  check(): void {
    this.remaining();
  }
}

export type WorkerReply<T> = { result: T } | { error: string };

export interface ProcessingWorker<Request, Result> {
  onmessage: ((event: MessageEvent<WorkerReply<Result>>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  onmessageerror: ((event: MessageEvent) => void) | null;
  postMessage(message: Request): void;
  terminate(): void;
}

/** A fresh worker owns all temporary state and is destroyed on every exit path. */
export function runIsolated<Request, Result>(
  createWorker: () => ProcessingWorker<Request, Result>,
  request: Request,
  budget: ProcessingBudget,
): Promise<Result> {
  return new Promise((resolve, reject) => {
    let worker: ProcessingWorker<Request, Result> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let settled = false;
    const finish = (error?: Error, result?: Result) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      if (worker) {
        worker.onmessage = null;
        worker.onerror = null;
        worker.onmessageerror = null;
        worker.terminate();
      }
      if (error) reject(error);
      else resolve(result as Result);
    };
    try {
      const remaining = budget.remaining();
      worker = createWorker();
      timer = setTimeout(() => finish(timeoutError(budget.label, budget.limits.maxProcessingMs)), remaining);
      worker.onmessage = (event) => {
        try {
          // A throttled/background tab may receive the reply before its overdue timer.
          budget.check();
          if ('error' in event.data) finish(new Error(event.data.error));
          else finish(undefined, event.data.result);
        } catch (error) {
          finish(error as Error);
        }
      };
      worker.onerror = () => finish(new Error(`${budget.label} failed. Try a smaller document or reload the page.`));
      worker.onmessageerror = () => finish(new Error(`Could not read the result of ${budget.label.toLowerCase()}.`));
      // Do not transfer input buffers: the workspace still needs its source bytes.
      worker.postMessage(request);
    } catch (error) {
      finish(error as Error);
    }
  });
}
