import { afterEach, describe, expect, it, vi } from 'vitest';
import { LIMITS } from '../src/lib/limits';
import { checkOutputSize, ProcessingBudget, runIsolated, type ProcessingWorker, type WorkerReply } from '../src/lib/resources';

class TestWorker implements ProcessingWorker<string, string> {
  onmessage: ((event: MessageEvent<WorkerReply<string>>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  onmessageerror: ((event: MessageEvent) => void) | null = null;
  postMessage = vi.fn();
  terminate = vi.fn();

  reply(data: WorkerReply<string>) {
    this.onmessage?.({ data } as MessageEvent<WorkerReply<string>>);
  }
}

afterEach(() => vi.useRealTimers());

describe('output size', () => {
  it('accepts the exact boundary and rejects one byte over it', () => {
    const limits = { ...LIMITS, maxOutputBytes: 16 };
    expect(() => checkOutputSize(new Uint8Array(16), limits)).not.toThrow();
    expect(() => checkOutputSize(new Uint8Array(17), limits)).toThrow(/output-size limit/i);
  });
});

describe('isolated processing', () => {
  it('returns a successful result, terminates the worker, and clears listeners and timers', async () => {
    vi.useFakeTimers();
    const worker = new TestWorker();
    const result = runIsolated(() => worker, 'request', new ProcessingBudget('Building', LIMITS));
    expect(worker.postMessage).toHaveBeenCalledWith('request');
    worker.reply({ result: 'done' });
    await expect(result).resolves.toBe('done');
    expect(worker.terminate).toHaveBeenCalledTimes(1);
    expect(worker.onmessage).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('terminates a hung operation at its deadline and allows a fresh operation afterwards', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const limits = { ...LIMITS, maxProcessingMs: 1000 };
    const hung = new TestWorker();
    const result = runIsolated(() => hung, 'request', new ProcessingBudget('Loading', limits));
    const rejected = expect(result).rejects.toThrow(/processing-time limit \(1 seconds\)/);
    await vi.advanceTimersByTimeAsync(1000);
    await rejected;
    expect(hung.terminate).toHaveBeenCalledOnce();
    hung.reply({ result: 'too late' });
    const fresh = new TestWorker();
    const retry = runIsolated(() => fresh, 'retry', new ProcessingBudget('Loading', limits));
    fresh.reply({ result: 'recovered' });
    await expect(retry).resolves.toBe('recovered');
  });

  it('counts earlier conversion/read time in the same file budget', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const budget = new ProcessingBudget('Loading', { ...LIMITS, maxProcessingMs: 1000 });
    await vi.advanceTimersByTimeAsync(800);
    const worker = new TestWorker();
    const result = runIsolated(() => worker, 'request', budget);
    const rejected = expect(result).rejects.toThrow(/processing-time limit/);
    await vi.advanceTimersByTimeAsync(200);
    await rejected;
    expect(worker.terminate).toHaveBeenCalledOnce();
  });

  it('rejects a late reply even when the timeout callback has not run', async () => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(0);
    const worker = new TestWorker();
    const result = runIsolated(() => worker, 'request', new ProcessingBudget('Loading', LIMITS));
    now.mockReturnValue(LIMITS.maxProcessingMs + 1);
    worker.reply({ result: 'late' });
    await expect(result).rejects.toThrow(/processing-time limit/);
    expect(worker.terminate).toHaveBeenCalledOnce();
    now.mockRestore();
  });

  it('does not start a worker when its budget has already expired', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const budget = new ProcessingBudget('Loading', { ...LIMITS, maxProcessingMs: 1000 });
    await vi.advanceTimersByTimeAsync(1001);
    const create = vi.fn(() => new TestWorker());
    await expect(runIsolated(create, 'request', budget)).rejects.toThrow(/processing-time limit/);
    expect(create).not.toHaveBeenCalled();
  });

  it('propagates document errors and terminates failed workers', async () => {
    const worker = new TestWorker();
    const result = runIsolated(() => worker, 'request', new ProcessingBudget('Loading'));
    worker.reply({ error: 'The file is encrypted.' });
    await expect(result).rejects.toThrow('The file is encrypted.');
    expect(worker.terminate).toHaveBeenCalledOnce();
  });

  it.each(['onerror', 'onmessageerror'] as const)('handles %s without leaving a worker running', async (event) => {
    const worker = new TestWorker();
    const result = runIsolated(() => worker, 'request', new ProcessingBudget('Loading'));
    if (event === 'onerror') worker.onerror?.({} as ErrorEvent);
    else worker.onmessageerror?.({} as MessageEvent);
    await expect(result).rejects.toThrow(/failed|could not read/i);
    expect(worker.terminate).toHaveBeenCalledOnce();
  });

  it('cleans up after postMessage fails, and reports unsupported workers', async () => {
    const worker = new TestWorker();
    worker.postMessage.mockImplementation(() => { throw new Error('Clone failed'); });
    await expect(runIsolated(() => worker, 'request', new ProcessingBudget('Loading'))).rejects.toThrow('Clone failed');
    expect(worker.terminate).toHaveBeenCalledOnce();
    await expect(runIsolated(() => { throw new Error('Worker unavailable'); }, 'request', new ProcessingBudget('Loading')))
      .rejects.toThrow('Worker unavailable');
  });
});
