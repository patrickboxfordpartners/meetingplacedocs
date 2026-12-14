import { describe, expect, it } from 'vitest';
import { createRenderQueue } from '../src/lib/thumbnails';

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe('thumbnail render queue', () => {
  it('never runs more jobs at once than its concurrency', async () => {
    const queue = createRenderQueue(2);
    let running = 0;
    let peak = 0;
    const gates = Array.from({ length: 5 }, () => deferred());
    const results = gates.map((gate, i) =>
      queue.run(async () => {
        running += 1;
        peak = Math.max(peak, running);
        await gate.promise;
        running -= 1;
        return i;
      })
    );
    await tick();
    expect(running).toBe(2);
    for (const gate of gates) {
      gate.resolve();
      await tick();
      await tick();
    }
    await expect(Promise.all(results)).resolves.toEqual([0, 1, 2, 3, 4]);
    expect(peak).toBe(2);
  });

  it('drops a queued job whose signal aborts before it starts', async () => {
    const queue = createRenderQueue(1);
    const gate = deferred();
    const first = queue.run(() => gate.promise);
    const controller = new AbortController();
    let started = false;
    const second = queue.run(async () => {
      started = true;
    }, controller.signal);
    controller.abort();
    await expect(second).rejects.toMatchObject({ name: 'AbortError' });
    gate.resolve();
    await first;
    await tick();
    expect(started).toBe(false);
  });

  it('rejects immediately for an already-aborted signal', async () => {
    const queue = createRenderQueue(1);
    const controller = new AbortController();
    controller.abort();
    await expect(queue.run(async () => 1, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('keeps going after a job fails', async () => {
    const queue = createRenderQueue(1);
    const failed = queue.run(async () => {
      throw new Error('render failed');
    });
    const next = queue.run(async () => 'ok');
    await expect(failed).rejects.toThrow('render failed');
    await expect(next).resolves.toBe('ok');
  });

  it('lets a job that already started finish even if its signal aborts', async () => {
    const queue = createRenderQueue(1);
    const controller = new AbortController();
    const gate = deferred<string>();
    const job = queue.run(() => gate.promise, controller.signal);
    await tick();
    controller.abort();
    gate.resolve('done');
    await expect(job).resolves.toBe('done');
  });
});
