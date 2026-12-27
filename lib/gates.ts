import type { ToolSet, UIMessage } from 'ai';
import { db } from './db';
import { allergenLabel, checkDish, type Dish } from './policy';
import { allowedAgain, ruledOut } from './query';

// What Genie's own code enforces around the tools, whatever the model decides.

const refusal = (code: string, message: string) => ({
  isError: true, content: [{ type: 'text', text: JSON.stringify({ error: { code, message } }) }],
});

/** A preview the user has already been shown. */
export interface Seen { id: string; total: number; ack_code: string | null }

/**
 * An order can only follow a preview that existed before the user spoke. So
 * place_order is offered only then, only for that preview, and once per message.
 */
export function offerTools({ place_order: place, ...others }: ToolSet, seen?: Seen): ToolSet {
  if (!seen) return others;
  let tried = false;
  return {
    ...others,
    place_order: {
      ...place,
      execute: async (input: any, options: any) => {
        if (tried) return refusal('ONE_TRY_PER_MESSAGE', 'Ask the user and wait for their next message.');
        if (String(input.confirmation_id ?? '').trim() !== seen.id) {
          return refusal('PREVIEW_NOT_SEEN', 'The user has not seen this preview yet. Show it and wait for their yes.');
        }
        tried = true;
        return place.execute!(input, options);
      },
    } as ToolSet[string],
  };
}

const placedOrder = (message: UIMessage) => message.parts.some((p) =>
  p.type === 'dynamic-tool' && p.toolName === 'place_order' && p.state === 'output-available' && !(p.output as any)?.isError);

/** Foods the user has ruled out since their last order, such as "no peanuts", and not let back in. */
export function saidToLeaveOut(messages: UIMessage[]): string[] {
  const current = messages.slice(messages.findLastIndex(placedOrder) + 1).filter((m) => m.role === 'user');
  const avoid = new Set<string>();
  for (const part of current.flatMap((m) => m.parts)) {
    if (part.type !== 'text') continue;
    allowedAgain(part.text).forEach((food) => avoid.delete(food));
    ruledOut(part.text).forEach((food) => avoid.add(food));
  }
  return [...avoid];
}

/** Keeps those foods out of every search and out of the cart, also when the model forgets to ask for it. */
export function leaveOut(tools: ToolSet, avoid: string[]): ToolSet {
  if (!avoid.length) return tools;
  const { search_restaurants: search, add_to_cart: add } = tools;
  return {
    ...tools,
    search_restaurants: {
      ...search,
      execute: (input: any, options: any) => search.execute!({ ...input, without: [...new Set([...input.without ?? [], ...avoid])] }, options),
    } as ToolSet[string],
    add_to_cart: {
      ...add,
      execute: async (input: any, options: any) => {
        const [dish] = await (await db()).query<Dish>('select * from dishes where id = $1', [String(input.dish_id ?? '').trim().toUpperCase()]);
        if (dish && input.mode !== 'remove' && checkDish(dish, { diet: 'nonveg', allergens: avoid, other_allergens: [] }).length) {
          return refusal('LEFT_OUT_THIS_TIME', `${dish.name} was not added. The user asked for no ${avoid.map(allergenLabel).join(' and no ')} in this order. If they want it after all, ask them to say that it is fine.`);
        }
        return add.execute!(input, options);
      },
    } as ToolSet[string],
  };
}
