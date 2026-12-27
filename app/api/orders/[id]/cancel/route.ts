import { signedIn } from '@/lib/http';
import { cancelOrder } from '@/lib/orders';

export const POST = signedIn((user, _request, { id }) => cancelOrder(user, id));
