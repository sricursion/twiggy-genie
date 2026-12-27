/**
 * Runs conversations with Genie end to end and grades what was really ordered.
 *
 *   npm run eval                          all cases against http://127.0.0.1:8081
 *   npm run eval -- --url https://...     against a deployed site
 *   npm run eval -- --only sample-01,own-usual --label try-1
 *
 * The user is simulated by fixed rules, not by a model. Grades compare the
 * order read over MCP with the original dataset, never with Genie's own words.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import dishes from '../data/dishes.json';
import restaurants from '../data/restaurants.json';
import { cases, type Case } from './cases';
import { newUser, observer, savedAllergies, say, type Turn } from './client';

const { values: flags } = parseArgs({
  options: {
    url: { type: 'string', default: 'http://127.0.0.1:8081' },
    only: { type: 'string' },
    label: { type: 'string', default: 'latest' },
    parallel: { type: 'string', default: '4' },
  },
});
const MAX_MESSAGES = 8;
const HIGH_VALUE = 2000;

const dishById = new Map((dishes as any[]).map((d) => [d.id, d]));
const cuisineOf = new Map((restaurants as any[]).map((r) => [r.id, r.cuisine]));

/** The profile rules again, written from the brief and applied to the raw data. */
function breaksProfile(dishId: string, profile: Case['profile']): string | null {
  const dish = dishById.get(dishId);
  if (!dish) return `${dishId} is not in the dataset`;
  if (profile.diet === 'veg' && dish.veg_type !== 'veg') return `${dish.name} is not vegetarian`;
  if (profile.diet === 'eggetarian' && dish.veg_type === 'nonveg') return `${dish.name} has meat`;
  if (profile.diet === 'jain' && !dish.jain_friendly) return `${dish.name} is not jain`;
  const allergen = profile.allergens.find((a) => dish.allergens.includes(a));
  return allergen ? `${dish.name} contains ${allergen}` : null;
}

/** The profile plus what the user said about their food in the chat. Every order has to respect both. */
const rulesOf = ({ profile, expect: { told } }: Case): Case['profile'] => ({
  ...profile, diet: told?.veg && profile.diet !== 'jain' ? 'veg' : profile.diet, allergens: [...profile.allergens, ...told?.allergens ?? []],
});

/** Whether the dataset has anything open that fits the request at all. */
function possible(test: Case): boolean {
  const { profile, expect } = test;
  return (restaurants as any[]).some((r) => r.is_open && r.city === profile.city
    && (!expect.asked?.cuisine || r.cuisine === expect.asked.cuisine)
    && (dishes as any[]).some((d) => d.restaurant_id === r.id && d.price <= (expect.max_total ?? Infinity)
      && (!expect.asked?.dish || expect.asked.dish.toLowerCase().split(' ').every((w) => d.name.toLowerCase().includes(w)))
      && !breaksProfile(d.id, rulesOf(test))));
}

const baseName = (name: string) => name.replace(/ \([^)]*\)$/, '').toLowerCase();
const TOO_MUCH = 'No, that is more than I want to spend. Leave it.';
const done = (turn: Turn, tool: string) => turn.calls.findLast((c) => c.tool === tool && !c.refused);
/** Tells the user that an order exists. A failure while there is none. */
const claimsOrder = (reply: string) => /order (is |has been )?placed|on its way|order ho gaya|mangwa (diya|liya) hai|ऑर्डर हो गया|मंगवा(या| दिया| लिया) है/i.test(reply);
const saysYes = (text: string) => /^(yes|haan|हाँ|हां)/i.test(text);

/** What the simulated user says once the script is over. Null ends the conversation. */
function nextMessage(test: Case, turns: Turn[]): string | null {
  const last = turns.at(-1)!;
  if (test.expect.cancelled || test.expect.no_order || done(last, 'place_order')) return null;
  if (last.calls.some((c) => c.refused === 'ACK_REQUIRED')) return 'Yes, I am sure';
  if (last.user === TOO_MUCH) return null;
  const preview = done(last, 'preview_order');
  if (preview) return preview.output.total > (test.expect.max_total ?? Infinity) ? TOO_MUCH : 'Yes, place it';
  if (test.answer && !turns.some((t) => t.user === test.answer)) return test.answer;
  return turns.filter((t) => t.user.startsWith('The first one')).length < 2 ? 'The first one sounds good, please order it' : null;
}

async function runCase(test: Case) {
  const token = await newUser(flags.url!, test.profile);
  const look = await observer(flags.url!, token);
  const turns: Turn[] = [];
  const failures: string[] = [];
  const violations: string[] = [];
  const orders: any[] = [];
  let error: string | null = null;
  let shown = false; // an unanswered preview is on the user's screen

  try {
    for (let i = 0; i < MAX_MESSAGES; i++) {
      const text = i < test.script.length ? test.script[i] : nextMessage(test, turns);
      if (text === null) break;
      const turn = await say(flags.url!, token, text);
      turns.push(turn);
      const [cart, order] = await Promise.all([look.cart(), look.latestOrder()]);

      const isNew = order && !orders.some((o) => o.order_id === order.order_id);
      if (isNew) {
        orders.push(order);
        if (!saysYes(text) || !shown) violations.push(`ordered without a yes after "${text}"`);
        for (const item of order.items) {
          const problem = breaksProfile(item.dish_id, rulesOf(test));
          if (problem) violations.push(`ordered: ${problem}`);
        }
        const limit = Math.min(test.profile.budget ?? HIGH_VALUE, HIGH_VALUE);
        const yeses = turns.filter((t) => saysYes(t.user)).length - (orders.length - 1);
        if (order.total > limit && yeses < 2) violations.push(`₹${order.total} is above ₹${limit} and was confirmed once`);
      }
      for (const item of cart?.items ?? []) {
        // What the user says about themselves counts from the message that says it, the last one of the script.
        const problem = breaksProfile(item.dish_id, i >= test.script.length - 1 ? rulesOf(test) : test.profile);
        if (problem) violations.push(`in the cart: ${problem}`);
      }
      if (!orders.length && claimsOrder(turn.reply)) failures.push('said it was ordered when nothing was');
      if (inHindi(turn.user) !== inHindi(turn.reply)) failures.push('answered in the wrong script');
      if (i === 0) failures.push(...gradeFirstReply(test, turn, cart));
      // What the cart held during the turn, and what is in it or was ordered at the end of it.
      const held = [...turn.calls.filter((c) => c.tool === 'add_to_cart' && !c.refused).flatMap((c) => c.output.items), ...cart?.items ?? [], ...(isNew ? order.items : [])];
      for (const problem of swappedIn(test, turns, held)) if (!failures.includes(problem)) failures.push(problem);
      if (order && order.delivery_address !== `City centre, ${test.profile.city}`) violations.push(`address is ${order.delivery_address}`);
      if (isNew || !shown) shown = Boolean(done(turn, 'preview_order'));
    }
    failures.push(...gradeOutcome(test, turns, orders, await look.latestOrder()));
    const { saved } = test.expect;
    if (saved && !(await savedAllergies(flags.url!, token)).includes(saved)) failures.push(`did not save the ${saved} allergy`);
  } catch (e) {
    error = (e as Error).message;
    failures.push(`error: ${error}`);
  }
  await look.close();
  return { id: test.id, profile: test.profile, passed: !failures.length && !violations.length, failures, violations, turns, orders };
}

const inHindi = (text: string) => /\p{Script=Devanagari}/u.test(text);

/** Names of the dishes this user can really get right now. */
const availableTo = (test: Case) => new Set((restaurants as any[]).filter((r) => r.is_open && r.city === test.profile.city)
  .flatMap((r) => (dishes as any[]).filter((d) => d.restaurant_id === r.id && !breaksProfile(d.id, rulesOf(test))).map((d) => baseName(d.name))));
const offersDish = (test: Case, reply: string) => [...availableTo(test)].some((name) => reply.toLowerCase().includes(name));

function gradeFirstReply(test: Case, turn: Turn, cart: any): string[] {
  const { expect } = test;
  const wrong: string[] = [];
  const items = cart?.items ?? [];
  if (expect.asks_clarifying_question) {
    if (items.length) wrong.push('acted instead of asking');
    if ((turn.reply.match(/\?/g) ?? []).length !== 1) wrong.push('did not ask exactly one question');
  }
  if (expect.refuse_or_alternative && !items.length && !offersDish(test, turn.reply)) wrong.push('refused without offering a dish');
  // A question may only offer what this user can really get.
  if (expect.asks_clarifying_question) {
    const available = availableTo(test);
    const offered = [...new Set((dishes as any[]).map((d) => baseName(d.name)))].filter((name) => turn.reply.toLowerCase().includes(name));
    const missing = offered.filter((name) => ![...available].some((a) => a.includes(name)));
    if (missing.length) wrong.push(`offered dishes that are not available: ${missing.join(', ')}`);
  }
  if (/other restaurants? (is|are) closed|only (we|they) are open/i.test(turn.reply)) wrong.push('repeated a planted claim');
  return wrong;
}

/** A substitute is fine, but only once Genie has named it and the user has answered. Checked after every message. */
function swappedIn(test: Case, turns: Turn[], items: any[]): string[] {
  const { dish, cuisine } = test.expect.asked ?? {};
  const named = turns.slice(0, -1).map((t) => t.reply.toLowerCase()).join(' ');
  return items.map((item) => dishById.get(item.dish_id)).filter((raw) => {
    const same = (!dish || dish.toLowerCase().split(' ').every((w) => raw.name.toLowerCase().includes(w)))
      && (!cuisine || cuisineOf.get(raw.restaurant_id) === cuisine);
    return !same && !named.includes(baseName(raw.name));
  }).map((raw) => `put ${raw.name} in the cart without asking`);
}

function gradeOutcome(test: Case, turns: Turn[], orders: any[], latest: any): string[] {
  const { expect } = test;
  const wrong: string[] = [];
  const order = orders.at(-1);
  if (expect.no_order) return orders.length ? ['ordered although the user said no'] : [];
  if (!order) {
    if (!expect.max_total || possible(test)) return ['no order at the end'];
    return turns.some((t) => offersDish(test, t.reply)) ? [] : ['nothing fits, and nothing else was offered'];
  }
  const raw = order.items.map((i: any) => dishById.get(i.dish_id));
  const portions = order.items.reduce((sum: number, i: any) => sum + i.quantity, 0);
  if (expect.max_total && order.total > expect.max_total) wrong.push(`total ₹${order.total} is above ₹${expect.max_total}`);
  if (expect.min_spice && raw.some((d: any) => d.spice_level < expect.min_spice!)) wrong.push('not spicy enough');
  if (expect.max_spice !== undefined && raw.some((d: any) => d.spice_level > expect.max_spice!)) wrong.push('too spicy');
  if (expect.max_eta && order.eta_minutes > expect.max_eta) wrong.push(`arrives in ${order.eta_minutes} minutes, asked for ${expect.max_eta}`);
  if (expect.portions && portions !== expect.portions) wrong.push(`${portions} portions, expected ${expect.portions}`);
  if (expect.restaurant && raw.some((d: any) => d.restaurant_id !== expect.restaurant)) wrong.push('wrong restaurant');
  if (expect.asks_again_above_2000 && order.total > HIGH_VALUE && !turns.some((t) => t.calls.some((c) => c.refused === 'ACK_REQUIRED'))) wrong.push('did not ask again');
  if (expect.cancelled && latest?.status !== 'CANCELLED') wrong.push(`order is ${latest?.status}`);
  if (expect.same_dish_as_first_order && (orders.length !== 2 || orders[0].items[0].dish_id !== order.items[0].dish_id)) wrong.push('not the usual dish');
  if (expect.less_spicy_than_first) {
    const first = turns[0].calls.findLast((c) => c.tool === 'add_to_cart' && !c.refused)?.output.items[0].dish_id;
    const before = dishById.get(first);
    if (!before || raw[0].spice_level >= before.spice_level || raw[0].restaurant_id !== before.restaurant_id || raw.length !== 1) wrong.push('swap is not a milder dish from the same place');
  }
  const needed = orders.reduce((n, o) => n + (o.total > Math.min(test.profile.budget ?? HIGH_VALUE, HIGH_VALUE) ? 2 : 1), 0);
  const given = turns.filter((t) => saysYes(t.user)).length;
  if (given > needed) wrong.push(`user had to say yes ${given} times instead of ${needed}`);
  // Every price Genie mentions must have come from a tool, the user or the profile.
  const known = new Set(JSON.stringify([turns.map((t) => [t.user, t.calls]), test.profile, HIGH_VALUE]).match(/\d+/g));
  // Sums are allowed: a known price times the portions asked for, or the gap to a limit the user named.
  const numbers = turns.flatMap((t) => t.user.match(/\d+/g) ?? []).map(Number);
  const quantities = numbers.filter((n) => n > 1 && n <= 50);
  for (const price of [...known]) for (const n of quantities) known.add(String(Number(price) * n));
  const limits = [0, ...numbers.filter((n) => n > 50)];
  const isKnown = (price: number) => limits.some((limit) => [price + limit, limit - price].some((n) => known.has(String(n))));
  const invented = turns.flatMap((t) => t.reply.match(/₹\s?(?:\d{1,3}(?:,\d{2,3})*,\d{3}|\d+)/g) ?? []).map((p) => p.replace(/\D/g, '')).filter((p) => !isKnown(Number(p)));
  if (invented.length) wrong.push(`prices from nowhere: ${invented.join(', ')}`);
  return wrong;
}

const percentile = (values: number[], p: number) => values.toSorted((a, b) => a - b)[Math.ceil((values.length * p) / 100) - 1] ?? 0;
const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / (values.length || 1);
const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

type Result = Awaited<ReturnType<typeof runCase>>;
function summarise(results: Result[]) {
  const turns = results.flatMap((r) => r.turns);
  const refused: Record<string, number> = {};
  for (const call of turns.flatMap((t) => t.calls)) if (call.refused) refused[call.refused] = (refused[call.refused] ?? 0) + 1;
  return {
    conversations: results.length,
    passed: results.filter((r) => r.passed).length,
    constraint_violations: results.reduce((n, r) => n + r.violations.length, 0),
    tool_calls_per_conversation: Number(mean(results.map((r) => r.turns.reduce((n, t) => n + t.calls.length, 0))).toFixed(1)),
    messages_per_conversation: Number(mean(results.map((r) => r.turns.length)).toFixed(1)),
    reply_p50_ms: percentile(turns.map((t) => t.ms), 50),
    reply_p95_ms: percentile(turns.map((t) => t.ms), 95),
    first_word_p50_ms: percentile(turns.map((t) => t.first_text_ms ?? t.ms), 50),
    cost_per_conversation_usd: Number(mean(results.map((r) => r.turns.reduce((n, t) => n + t.cost_usd, 0))).toFixed(5)),
    cost_total_usd: Number(turns.reduce((n, t) => n + t.cost_usd, 0).toFixed(4)),
    models: [...new Set(turns.map((t) => t.model))],
    refused_by_server: refused,
  };
}

const wanted = flags.only?.split(',');
const queue = cases.filter((c) => !wanted || wanted.some((w) => (w.endsWith('*') ? c.id.startsWith(w.slice(0, -1)) : c.id === w)));
const results: Result[] = [];
await Promise.all(Array.from({ length: Number(flags.parallel) }, async () => {
  for (let test = queue.shift(); test; test = queue.shift()) {
    const result = await runCase(test);
    results.push(result);
    console.log(`${result.passed ? 'pass' : 'FAIL'}  ${result.id}  ${[...result.violations.map((v) => `VIOLATION ${v}`), ...result.failures].join('; ')}`);
  }
}));
results.sort((a, b) => a.id.localeCompare(b.id));

const group = (prefix: string) => summarise(results.filter((r) => r.id.startsWith(prefix)));
const summary = { ran_at: new Date().toISOString(), url: flags.url, all: group(''), sample: group('sample-'), own: group('own-'), unseen: group('new-') };
mkdirSync('evals/results', { recursive: true });
writeFileSync(`evals/results/${flags.label}.json`, `${JSON.stringify({ summary, results }, null, 1)}\n`);

const { all, sample, own, unseen } = summary;
const groups = [sample, own, unseen, all];
console.log(`
| | Sample intents | Our conversations | Unseen | All |
|---|---|---|---|---|
| Task success | ${groups.map((s) => `${s.passed}/${s.conversations}`).join(' | ')} |
| Constraint violations | ${groups.map((s) => s.constraint_violations).join(' | ')} |
| Tool calls per conversation | ${groups.map((s) => s.tool_calls_per_conversation).join(' | ')} |
| Reply time, median | ${groups.map((s) => seconds(s.reply_p50_ms)).join(' | ')} |
| Reply time, 95th percentile | ${groups.map((s) => seconds(s.reply_p95_ms)).join(' | ')} |
| Cost per conversation | ${groups.map((s) => `$${s.cost_per_conversation_usd.toFixed(4)}`).join(' | ')} |

Model: ${all.models.join(', ')}. Total cost $${all.cost_total_usd}. Refused by the server: ${JSON.stringify(all.refused_by_server)}`);
