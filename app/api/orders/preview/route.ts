import { signedIn } from '@/lib/http';
import { previewOrder } from '@/lib/orders';

export const POST = signedIn((user) => previewOrder(user));
