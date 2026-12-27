import { limitRate } from '@/lib/auth';
import { ToolError } from '@/lib/errors';
import { addToGroup, viewGroup } from '@/lib/group';
import { clientIp, open, readJson } from '@/lib/http';

export const GET = open(async (request, { code }) => {
  await limitRate(`group:${clientIp(request)}`, 120, 60);
  return viewGroup(code);
});

export const POST = open(async (request, { code }) => {
  await limitRate(`group:${clientIp(request)}`, 120, 60);
  const body = await readJson(request);
  const name = String(body.name ?? '').replace(/[^\p{L}\p{M}\p{N} .'-]/gu, '').trim().slice(0, 30);
  if (!name) throw new ToolError('NAME_NEEDED', 'Enter your name first.', 'Enter a name.', {}, 400);
  return addToGroup(code, name, String(body.dish_id ?? ''));
});
