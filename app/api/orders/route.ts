import { readJson, signedIn } from '@/lib/http';
import { listOrders, placeOrder } from '@/lib/orders';

export const GET = signedIn(async (user) => ({ orders: await listOrders(user) }));

export const POST = signedIn(async (user, request) => {
  const body = await readJson(request);
  const order = await placeOrder(user, {
    confirmation_id: String(body.confirmation_id ?? ''),
    acknowledgement_code: body.acknowledgement_code == null ? undefined : String(body.acknowledgement_code),
  });
  return Response.json(order, { status: 201 });
});
