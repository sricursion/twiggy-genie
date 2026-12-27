import { activeGroup, createGroup } from '@/lib/group';
import { signedIn } from '@/lib/http';

const link = (request: Request, code: string) => new URL(`/g/${code}`, request.headers.get('origin') ?? request.url).href;

export const GET = signedIn(async (user, request) => {
  const code = await activeGroup(user);
  return { url: code && link(request, code) };
});

export const POST = signedIn(async (user, request) => ({ url: link(request, await createGroup(user)) }));
