import { signedIn } from '@/lib/http';
import { trackOrder } from '@/lib/orders';

export const GET = signedIn((user, _request, { id }) => trackOrder(user, id));
