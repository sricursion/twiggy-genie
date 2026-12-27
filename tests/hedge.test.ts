import { afterEach, expect, it, vi } from 'vitest';
import { hedgedFetch } from '../lib/hedge';

const stream = (after: number, text: string, status = 200, signal?: AbortSignal | null) => new Response(new ReadableStream({
  start(controller) {
    controller.enqueue(new TextEncoder().encode(': still working\n\n'));
    const timer = setTimeout(() => { controller.enqueue(new TextEncoder().encode(`data: ${text}\n\n`)); controller.close(); }, after);
    signal?.addEventListener('abort', () => { clearTimeout(timer); controller.error(signal.reason); });
  },
}), { status });

const calls: (AbortSignal | null | undefined)[] = [];
function provider(...answers: [after: number, text: string, status?: number][]) {
  calls.length = 0;
  vi.useFakeTimers();
  vi.stubGlobal('fetch', async (_: unknown, init: RequestInit) => {
    calls.push(init.signal);
    const [after, text, status] = answers[calls.length - 1];
    return stream(after, text, status, init.signal);
  });
}
const ask = async () => {
  const answer = hedgedFetch('https://model.test').then((r) => r.text());
  await vi.advanceTimersByTimeAsync(60_000);
  return answer;
};
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it('asks once when the model answers in time', async () => {
  provider([1000, 'first']);
  expect(await ask()).toBe(': still working\n\ndata: first\n\n');
  expect(calls).toHaveLength(1);
});

it('asks again when nothing comes, uses the quicker answer and drops the other', async () => {
  provider([28_000, 'first'], [1000, 'second']);
  expect(await ask()).toContain('data: second');
  expect(calls.map((s) => s!.aborted)).toEqual([true, false]);
});

it('keeps waiting for the first call when the second is refused', async () => {
  provider([9000, 'first'], [100, 'busy', 429]);
  expect(await ask()).toContain('data: first');
});
