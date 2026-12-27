import { createUIMessageStreamResponse, generateId, toUIMessageStream, type UIMessage } from 'ai';
import { limitRate } from '@/lib/auth';
import { db } from '@/lib/db';
import { ToolError } from '@/lib/errors';
import { runGenie } from '@/lib/genie';
import { clientIp, readJson, sessionToken, signedIn } from '@/lib/http';
import type { Profile } from '@/lib/policy';

export const maxDuration = 120;

const HISTORY = 200;
// On your own computer only you spend your key, and one run of the evals is about 200 messages.
const DAILY_MESSAGES = Number(process.env.GENIE_DAILY_MESSAGES ?? (process.env.VERCEL ? 600 : 10_000));
const ENOUGH = 'Genie has answered all the messages it can today. You can still order from the menu.';

export interface ReplyStats { model: string; ms: number; steps: number; input_tokens: number; output_tokens: number; cost_usd: number }

async function loadChat(user: Profile): Promise<UIMessage[]> {
  const rows = await (await db()).query(
    `select * from (select id, role, parts, created_at from chat_messages where user_id = $1 order by created_at desc limit $2) m
     order by created_at`, [user.id, HISTORY]);
  return rows.map(({ id, role, parts }) => ({ id, role, parts }) as UIMessage);
}

const save = async (user: Profile, message: UIMessage) => (await db()).query(
  `insert into chat_messages (id, user_id, role, parts) values ($1, $2, $3, $4::jsonb)
   on conflict (user_id, id) do update set parts = excluded.parts`,
  [message.id, user.id, message.role, JSON.stringify(message.parts)]);

const mcpUrl = (request: Request) =>
  process.env.VERCEL_ENV === 'production' && process.env.VERCEL_PROJECT_PRODUCTION_URL
    ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}/mcp`
    : new URL('/mcp', request.url).href;

export const GET = signedIn(async (user) => ({ messages: await loadChat(user) }), { assistants: 'test users' });

export const DELETE = signedIn(async (user) => {
  await (await db()).query('delete from chat_messages where user_id = $1', [user.id]);
  return { ok: true };
}, { assistants: 'test users' });

// The browser sends only the new text. History comes from the database, so a
// caller cannot forge an earlier tool result or an earlier reply.
export const POST = signedIn(async (user, request) => {
  const started = Date.now();
  const text = String((await readJson(request)).text ?? '').trim().slice(0, 2000);
  if (!text) throw new ToolError('EMPTY_MESSAGE', 'Type a message first.', 'Send some text.', {}, 400);
  await limitRate(`chat:${user.id}`, 20, 60);
  // The model costs money, so one visitor cannot use up the day and one day cannot use up the month.
  await limitRate(`chat:${clientIp(request)}`, DAILY_MESSAGES / 2, 86_400, ENOUGH);
  await limitRate('chat:all', DAILY_MESSAGES, 86_400, ENOUGH);

  const message: UIMessage = { id: generateId(), role: 'user', parts: [{ type: 'text', text }] };
  // The same text sent again after it got no answer replaces the first try, so "order a dosa" does not count twice.
  await (await db()).query(
    `delete from chat_messages where user_id = $1 and role = 'user' and parts = $2::jsonb
     and id = (select id from chat_messages where user_id = $1 order by created_at desc limit 1)`, [user.id, JSON.stringify(message.parts)]);
  await save(user, message);
  const messages = await loadChat(user);
  const result = await runGenie({
    user, token: sessionToken(request)!, mcpUrl: mcpUrl(request), messages, abortSignal: request.signal,
  });

  const stats: ReplyStats = { model: '', ms: 0, steps: 0, input_tokens: 0, output_tokens: 0, cost_usd: 0 };
  return createUIMessageStreamResponse({
    stream: toUIMessageStream({
      stream: result.stream,
      sendReasoning: false,
      originalMessages: messages,
      generateMessageId: generateId,
      messageMetadata: ({ part }) => {
        if (part.type === 'finish-step') {
          stats.steps++;
          stats.model = part.response.modelId;
          // With your own provider key OpenRouter charges nothing itself, and the provider's price is the real cost.
          const usage = (part.providerMetadata?.openrouter as any)?.usage;
          stats.cost_usd += Math.max(usage?.cost ?? 0, usage?.costDetails?.upstreamInferenceCost ?? 0);
        }
        if (part.type === 'finish') {
          stats.ms = Date.now() - started;
          stats.input_tokens = part.totalUsage.inputTokens ?? 0;
          stats.output_tokens = part.totalUsage.outputTokens ?? 0;
          console.log(JSON.stringify({ event: 'genie', user: user.id, ...stats }));
          return stats;
        }
      },
      onEnd: async ({ responseMessage }) => {
        if (responseMessage.parts.length) await save(user, responseMessage);
      },
      onError: () => 'Genie could not answer just now. Your cart is safe, and you can also order from the menu.',
    }),
  });
}, { assistants: 'test users' });
