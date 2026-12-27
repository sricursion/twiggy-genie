import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

export interface Call { tool: string; input: any; output: any; refused: string | null }
export interface Turn { user: string; reply: string; calls: Call[]; ms: number; first_text_ms: number | null; model: string; cost_usd: number; input_tokens: number; output_tokens: number }

export async function newUser(base: string, profile: object): Promise<string> {
  const response = await fetch(`${base}/api/eval/token`, { method: 'POST', body: JSON.stringify(profile) });
  if (!response.ok) throw new Error(`token: ${response.status} ${await response.text()}`);
  return (await response.json()).token;
}

export async function savedAllergies(base: string, token: string): Promise<string[]> {
  const response = await fetch(`${base}/api/profile`, { headers: { authorization: `Bearer ${token}` } });
  return (await response.json()).user.allergens;
}

/** Sends one message to Genie and reads the stream a browser would read. */
export async function say(base: string, token: string, user: string): Promise<Turn> {
  const started = Date.now();
  const response = await fetch(`${base}/api/chat`, {
    method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ text: user }),
  });
  if (!response.ok) throw new Error(`chat: ${response.status} ${await response.text()}`);
  const turn: Turn = { user, reply: '', calls: [], ms: 0, first_text_ms: null, model: '', cost_usd: 0, input_tokens: 0, output_tokens: 0 };
  const open = new Map<string, Call>();
  const decoder = new TextDecoder();
  let draft = '';
  let buffer = '';
  for await (const chunk of response.body as any) {
    buffer += decoder.decode(chunk, { stream: true });
    for (let end = buffer.indexOf('\n\n'); end >= 0; end = buffer.indexOf('\n\n')) {
      const line = buffer.slice(0, end).replace(/^data: /, '');
      buffer = buffer.slice(end + 2);
      if (!line.startsWith('{')) continue;
      const event = JSON.parse(line);
      if (event.type === 'text-delta') { turn.first_text_ms ??= Date.now() - started; turn.reply += event.delta; }
      if (event.type === 'text-end') turn.reply += '\n';
      if (event.type === 'tool-input-available') {
        // The app shows only what comes after the last tool call, so only that is graded.
        draft = turn.reply || draft;
        turn.reply = '';
        const call: Call = { tool: event.toolName, input: event.input, output: null, refused: null };
        open.set(event.toolCallId, call);
        turn.calls.push(call);
      }
      if (event.type === 'tool-output-available') {
        const call = open.get(event.toolCallId)!;
        call.output = event.output.structuredContent ?? null;
        if (event.output.isError) {
          try { call.refused = JSON.parse(event.output.content[0].text).error.code; } catch { call.refused = 'ERROR'; }
        }
      }
      if (event.type === 'error') throw new Error(event.errorText);
      if (event.type === 'finish' && event.messageMetadata) {
        const { model, cost_usd, input_tokens, output_tokens } = event.messageMetadata;
        Object.assign(turn, { model, cost_usd, input_tokens, output_tokens });
      }
    }
  }
  turn.reply = (turn.reply.trim() || draft).trim();
  turn.ms = Date.now() - started;
  return turn;
}

/** A second MCP connection that only looks. Grades come from what it sees, not from what Genie says. */
export async function observer(base: string, token: string) {
  const client = new Client({ name: 'twiggy-evals', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  }));
  const read = async (name: string): Promise<any> => {
    const result = await client.callTool({ name, arguments: {} });
    return result.isError ? null : result.structuredContent;
  };
  return { cart: () => read('view_cart'), latestOrder: () => read('track_order'), close: () => client.close() };
}
