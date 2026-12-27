import { signedIn } from '@/lib/http';
import { trackOrder } from '@/lib/orders';

export const maxDuration = 300;

const CLOSE_AFTER_MS = 280_000;
const RECHECK_MS = 10_000;

/**
 * Server-sent events: the order now, then again each time its status changes.
 * It sleeps until the next scheduled change, and wakes early now and then to
 * notice a cancellation. EventSource reconnects by itself if this ends first.
 */
export const GET = signedIn(async (user, request, { id }) => {
  const first = await trackOrder(user, id);
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (order: object) => controller.enqueue(encoder.encode(`event: order\ndata: ${JSON.stringify(order)}\n\n`));
      const started = Date.now();
      let order = first;
      send(order);
      try {
        while (order.next_status && !request.signal.aborted && Date.now() - started < CLOSE_AFTER_MS) {
          const untilNext = Date.parse(order.next_status.at) - Date.now() + 100;
          await new Promise((done) => setTimeout(done, Math.min(Math.max(untilNext, 250), RECHECK_MS)));
          const latest = await trackOrder(user, id);
          if (latest.status !== order.status) send(latest);
          else controller.enqueue(encoder.encode(': still here\n\n'));
          order = latest;
        }
        controller.close();
      } catch {
        // The browser went away, or the database hiccuped. EventSource retries.
        try { controller.close(); } catch {}
      }
    },
  });
  return new Response(stream, {
    headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform' },
  });
});
