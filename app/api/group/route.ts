import { createGroup } from '@/lib/group';
import { signedIn } from '@/lib/http';

export const POST = signedIn(async (user, request) =>
  ({ url: new URL(`/g/${await createGroup(user)}`, request.headers.get('origin') ?? request.url).href }));
