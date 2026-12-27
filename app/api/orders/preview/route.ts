import { ToolError } from '@/lib/errors';
import { readJson, signedIn } from '@/lib/http';
import { previewOrder } from '@/lib/orders';

export const POST = signedIn(async (user, request) => {
  const { max_total } = await readJson(request);
  if (max_total !== undefined && typeof max_total !== 'number') {
    throw new ToolError('BAD_LIMIT', 'max_total must be a number.', 'Send for example {"max_total": 300}.', {}, 400);
  }
  return previewOrder(user, { max_total });
});
