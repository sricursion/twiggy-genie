import { getMenu } from '@/lib/catalog';
import { signedIn } from '@/lib/http';

export const GET = signedIn((user, _request, { id }) => getMenu(user, id));
