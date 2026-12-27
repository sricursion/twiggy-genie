import type { DynamicToolUIPart } from 'ai';
import { rupees } from './api';

/** One line of plain language for each tool call, with the raw data one click away. */
function describe(name: string, input: any, output: any): string {
  const i = input ?? {};
  const found = output?.structuredContent;
  switch (name) {
    case 'search_restaurants': {
      const limits = [i.query, i.cuisine, i.veg_only && 'veg', i.min_spice != null && `spice ${i.min_spice}+`, i.max_spice != null && `spice up to ${i.max_spice}`,
        i.max_price != null && `up to ${rupees(i.max_price)}`, i.max_eta_minutes != null && `within ${i.max_eta_minutes} min`,
        i.min_rating != null && `rated ${i.min_rating}+`, i.without?.length && `no ${i.without.join(', ')}`].filter(Boolean).join(', ');
      return `Searched for ${limits || 'dishes'}${found ? `: ${found.total_matching_dishes} ${found.total_matching_dishes === 1 ? 'match' : 'matches'}` : ''}`;
    }
    case 'get_menu':
      return found ? `Read the menu of ${found.restaurant.name}: ${found.dishes.length} dishes fit, ${found.blocked_dishes.length} left out` : 'Reading a menu';
    case 'add_to_cart':
      return found ? `Changed the cart: ${found.items.map((x: any) => `${x.quantity} × ${x.name}`).join(', ') || 'now empty'}` : 'Changing the cart';
    case 'view_cart': return 'Looked at the cart';
    case 'preview_order': return found ? `Previewed the order: ${rupees(found.total)}` : 'Previewing the order';
    case 'place_order': return found ? `Placed order ${found.order_id}` : 'Placing the order';
    case 'track_order': return found ? `Checked order ${found.order_id}: ${found.status}` : 'Checking the order';
    case 'cancel_order': return found ? `Cancelled order ${found.order_id}` : 'Cancelling the order';
    case 'save_to_profile':
      return found ? `Saved to your profile: ${[...(i.allergies ?? []).map((a: string) => `no ${a}`), i.diet].filter(Boolean).join(', ')}` : 'Saving to your profile';
    default: return name;
  }
}

function refusal(output: any): { code: string; message: string } | null {
  if (!output?.isError) return null;
  try { return JSON.parse(output.content[0].text).error; } catch { return { code: 'ERROR', message: output.content?.[0]?.text ?? 'The tool failed' }; }
}

export function Trace({ parts }: { parts: DynamicToolUIPart[] }) {
  return (
    <ol className="trace">
      {parts.map((part) => {
        const output = part.state === 'output-available' ? (part.output as any) : null;
        const refused = refusal(output);
        const running = part.state === 'input-streaming' || part.state === 'input-available';
        const state = refused || part.state === 'output-error' ? 'refused' : running ? 'running' : 'done';
        return (
          <li key={part.toolCallId} data-state={state}>
            <details>
              <summary>{refused ? `Server refused: ${refused.message}` : describe(part.toolName, part.input, refused ? null : output)}</summary>
              <pre>{`${part.toolName}(${JSON.stringify(part.input ?? {})})\n\n${JSON.stringify(output?.structuredContent ?? output ?? {}, null, 1).slice(0, 4000)}`}</pre>
            </details>
          </li>
        );
      })}
    </ol>
  );
}
