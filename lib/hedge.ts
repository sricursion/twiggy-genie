const WAIT_MS = 4000;

interface Attempt { response: Response; reader: ReadableStreamDefaultReader<Uint8Array>; head: Uint8Array[]; stop: AbortController }

/** Sends the request and waits until the model says something. Lines that only keep the connection open do not count. */
async function send(input: Parameters<typeof fetch>[0], init: RequestInit | undefined, stop: AbortController): Promise<Attempt> {
  const signal = init?.signal ? AbortSignal.any([init.signal, stop.signal]) : stop.signal;
  const response = await fetch(input, { ...init, signal });
  const reader = (response.body ?? new Blob([]).stream()).getReader();
  const head: Uint8Array[] = [];
  const decoder = new TextDecoder();
  for (let text = ''; !/^data:/m.test(text);) {
    const { done, value } = await reader.read();
    if (done) break;
    head.push(value);
    text += decoder.decode(value, { stream: true });
  }
  return { response, reader, head, stop };
}

/**
 * Model providers now and then leave one call waiting for 20 seconds while the
 * next is answered in one. When a call has said nothing after a few seconds,
 * the same request is sent again, and whichever speaks first is used.
 */
export const hedgedFetch: typeof fetch = async (input, init) => {
  const stops = [new AbortController(), new AbortController()];
  const first = send(input, init, stops[0]);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => { timer = setTimeout(resolve, WAIT_MS, null); });
  let won = await Promise.race([first, late]).finally(() => clearTimeout(timer));
  if (!won) {
    const second = send(input, init, stops[1]).then((attempt) => {
      if (!attempt.response.ok) throw new Error(`second try: ${attempt.response.status}`);
      return attempt;
    });
    won = await Promise.any([first, second]).catch(() => first);
  }
  const { response, reader, head, stop } = won;
  for (const other of stops) if (other !== stop) other.abort();
  const body = new ReadableStream<Uint8Array>({
    start(controller) { for (const chunk of head) controller.enqueue(chunk); },
    async pull(controller) {
      const { done, value } = await reader.read();
      if (done) controller.close();
      else controller.enqueue(value);
    },
    cancel: (reason) => reader.cancel(reason),
  });
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
};
