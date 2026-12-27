'use client';

import { useChat } from '@ai-sdk/react';
import { DefaultChatTransport, type DynamicToolUIPart, type UIMessage } from 'ai';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import type { ReplyStats } from '@/app/api/chat/route';
import type { Profile } from '@/lib/policy';
import { api, clock, rupees, STATUS_TEXT, type Cart, type Order, type Preview } from './api';
import { Timeline } from './OrderPanel';
import { Trace } from './Trace';
import { useVoice } from './voice';

type Message = UIMessage<ReplyStats>;
interface Ideas { meal: string; city: string; weather: string | null; ideas: { text: string; why: string }[] }

const isTool = (part: Message['parts'][number]): part is DynamicToolUIPart => part.type === 'dynamic-tool';
const join = (parts: Message['parts']) => parts.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join('\n').trim();
/** What Genie wrote before its last tool call is a draft. The text after it says the same with the results in hand. */
const textOf = ({ role, parts }: Message) => {
  if (role === 'user') return join(parts);
  // The model sometimes drops the space before a number: "rated at4.9".
  return (join(parts.slice(parts.findLastIndex(isTool) + 1)) || join(parts)).replace(/([a-z])(\d)/g, '$1 $2');
};

/** The result of the last successful call of one tool in a message. */
function lastResult(message: Message, tool: string): any {
  const part = message.parts.filter(isTool).findLast((p) => p.toolName === tool && p.state === 'output-available' && !(p.output as any)?.isError);
  return part?.state === 'output-available' ? (part.output as any).structuredContent : null;
}

function Text({ text }: { text: string }) {
  return <p className="text">{text.split(/\*\*(.+?)\*\*/g).map((piece, i) => (i % 2 ? <strong key={i}>{piece}</strong> : piece))}</p>;
}

function PreviewCard({ preview, live, onYes, onChange }: { preview: Preview; live: boolean; onYes: () => void; onChange: () => void }) {
  return (
    <div className="card preview">
      <h3>{preview.restaurant?.name}</h3>
      <ul className="history">{preview.items.map((i) => <li key={i.dish_id}>{i.quantity} × {i.name} <span className="price">{rupees(i.line_total)}</span></li>)}</ul>
      <dl className="totals">
        <div><dt>Total</dt><dd>{rupees(preview.total)}</dd></div>
        {preview.eta_minutes !== null && <div><dt>Arrives in</dt><dd>about {preview.eta_minutes} min</dd></div>}
        <div><dt>To</dt><dd>{preview.delivery_address}</dd></div>
      </dl>
      {preview.second_yes_reasons.map((r) => <p key={r} className="notice">{r[0].toUpperCase() + r.slice(1)}. You will be asked twice.</p>)}
      {live && (
        <div className="actions">
          <button className="primary" onClick={onYes}>Yes, place it</button>
          <button onClick={onChange}>Change something</button>
        </div>
      )}
    </div>
  );
}

export function Chat({ user, orders, cart, onChange }: { user: Profile; orders: Order[]; cart: Cart | null; onChange: () => Promise<void> }) {
  const transport = useMemo(() => new DefaultChatTransport<Message>({
    api: '/api/chat',
    prepareSendMessagesRequest: ({ messages }) => ({ body: { text: textOf(messages.at(-1)!) } }),
  }), []);
  const [input, setInput] = useState('');
  const [ideas, setIdeas] = useState<Ideas | null>(null);
  const [language, setLanguage] = useState('en-IN');
  const [aloud, setAloud] = useState(false);
  const [updates, setUpdates] = useState<{ after: string; text: string; at: string }[]>([]);
  const box = useRef<HTMLTextAreaElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const aloudNow = useRef(aloud);
  aloudNow.current = aloud;
  // After a spoken message Genie reads its reply and then listens again, so a whole order needs no hands.
  const talking = useRef(false);

  const { messages, setMessages, sendMessage, status, error, stop } = useChat<Message>({
    transport,
    onFinish: ({ message }) => {
      void onChange();
      // Once the order is placed there is nothing to answer, and an open microphone would silence the delivery updates.
      if (lastResult(message, 'place_order')) talking.current = false;
      if (aloudNow.current) voice.speak(textOf(message), () => { if (talking.current) voice.listen(language); });
    },
  });
  const busy = status === 'submitted' || status === 'streaming';
  const send = (text: string) => { if (text.trim() && !busy) { void sendMessage({ text: text.trim() }); setInput(''); } };
  const type = (text: string) => { talking.current = false; voice.hush(); send(text); };
  const voice = useVoice((text) => { talking.current = true; setAloud(true); send(text); });

  useEffect(() => { void api<{ messages: Message[] }>('/api/chat').then((r) => setMessages(r.messages)).catch(() => {}); }, [setMessages]);
  useEffect(() => { void api<Ideas>('/api/suggestions').then(setIdeas).catch(() => {}); }, [user.profile_version]);

  // Keep the cart beside the chat in step while Genie is still working.
  const finishedTools = messages.at(-1)?.parts.filter((p) => isTool(p) && p.state === 'output-available').length ?? 0;
  useEffect(() => { if (busy && finishedTools) void onChange(); }, [finishedTools]); // eslint-disable-line react-hooks/exhaustive-deps

  const tell = (list: { text: string; at: string }[]) => {
    if (!list.length) return;
    setUpdates((before) => [...before, ...list.map((u) => ({ ...u, after: messages.at(-1)?.id ?? '' }))]);
    if (aloudNow.current && !busy) voice.speak(list.map((u) => u.text).join(' '));
  };

  // Friends add dishes from a shared link. Say so in the chat.
  const shares = useRef<Record<string, number> | null>(null);
  useEffect(() => {
    if (!cart) return;
    const now: Record<string, number> = {};
    const news: string[] = [];
    for (const item of cart.items) {
      for (const { name, quantity } of item.added_by) {
        const key = `${name} ${item.dish_id}`;
        now[key] = quantity;
        const more = quantity - (shares.current?.[key] ?? 0);
        if (shares.current && more > 0) news.push(`${name} added ${more} × ${item.name}, ${rupees(more * item.unit_price)}.`);
      }
    }
    shares.current = now;
    tell(news.map((text) => ({ text, at: new Date().toISOString() })));
  }, [cart]); // eslint-disable-line react-hooks/exhaustive-deps

  // Order updates arrive by server push and are written into the conversation.
  const known = useRef<Record<string, string>>({});
  useEffect(() => {
    for (const order of orders) {
      const before = known.current[order.order_id];
      if (before && before !== order.status) {
        tell([{ text: `${order.restaurant}: ${STATUS_TEXT[order.status].toLowerCase()}.`, at: order.timeline.at(-1)!.at }]);
      }
      known.current[order.order_id] = order.status;
    }
  }, [orders]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [messages, updates, status]);
  useEffect(() => {
    const focus = (event: KeyboardEvent) => {
      if (event.key === '/' && !/INPUT|TEXTAREA|SELECT/.test((event.target as HTMLElement).tagName)) { event.preventDefault(); box.current?.focus(); }
    };
    window.addEventListener('keydown', focus);
    return () => window.removeEventListener('keydown', focus);
  }, []);

  const lines = (after: string) => updates.filter((u) => u.after === after).map((u, i) => (
    <p key={i} className="update"><time dateTime={u.at}>{clock(u.at)}</time> {u.text}</p>
  ));

  // Screen readers hear each finished answer or update once, not every word as it streams in.
  const answer = messages.at(-1);
  const news = updates.filter((u) => u.after === (answer?.id ?? '')).at(-1);
  // The server's own refusals, such as a daily limit, come as JSON. Trying again would not help there.
  const refused = error?.message.startsWith('{') ? JSON.parse(error.message).error?.message : null;
  // A reply that failed before its first word leaves an empty message behind.
  const empty = error && !answer?.parts.some((p) => p.type === 'text' || isTool(p));
  const asked = empty ? messages.at(-2) : answer;
  const unanswered = !busy && !refused && asked?.role === 'user' ? asked : null;
  const failed = refused ?? error?.message ?? (unanswered ? 'Genie did not answer this message. Your cart is safe.' : null);
  const spoken = news?.text ?? (answer?.role === 'assistant' ? textOf(answer) : '');

  return (
    <section className="chat">
      <p className="unseen" role="status">{busy ? '' : spoken}</p>
      <div className="log">
        {!messages.length && (
          <div className="start">
            <h1>What would you like to eat{user.kind === 'guest' ? '' : `, ${user.name}`}?</h1>
            <p>
              {ideas ? `It is ${ideas.meal} in ${ideas.city}${ideas.weather ? `, ${ideas.weather}` : ''}. ` : ''}
              {voice.supported ? 'Type, or press Speak and talk: Genie answers aloud and then listens for your yes.' : 'Type what you feel like.'}
            </p>
            {ideas && ideas.ideas.length > 0 && (
              <ul className="ideas">{ideas.ideas.map((idea) => (
                <li key={idea.text}><button onClick={() => type(idea.text)}><strong>{idea.text}</strong> <small>{idea.why}</small></button></li>
              ))}</ul>
            )}
          </div>
        )}
        {lines('')}
        {messages.map((message, index) => {
          const last = index === messages.length - 1;
          const preview: Preview | null = message.role === 'assistant' ? lastResult(message, 'preview_order') : null;
          const placed: Order | null = message.role === 'assistant' ? lastResult(message, 'place_order') : null;
          const order = placed && (orders.find((o) => o.order_id === placed.order_id) ?? placed);
          const tools = message.parts.filter(isTool);
          const stats = message.metadata;
          return (
            <Fragment key={message.id}>
              <article className={message.role}>
                {tools.length > 0 && <Trace parts={tools} />}
                {textOf(message) && <Text text={textOf(message)} />}
                {preview && !placed && (!busy || !last) && (
                  <PreviewCard preview={preview} live={last && !busy} onYes={() => type('Yes, place the order')} onChange={() => box.current?.focus()} />
                )}
                {order && <div className="card preview"><h3>{order.restaurant}, {rupees(order.total)}</h3><Timeline order={order} /></div>}
                {stats && <p className="stats">{(stats.ms / 1000).toFixed(1)} s · {tools.length} tool {tools.length === 1 ? 'call' : 'calls'} · {stats.model} · ${stats.cost_usd.toFixed(4)}</p>}
              </article>
              {lines(message.id)}
            </Fragment>
          );
        })}
        {status === 'submitted' && <p className="hint">Genie is thinking.</p>}
        {failed && (
          <p className="error" role="alert">
            {failed} {unanswered && <button type="button" className="link" onClick={() => { setMessages(messages.slice(0, messages.indexOf(unanswered))); type(textOf(unanswered)); }}>Try again</button>}
          </p>
        )}
        <div ref={end} />
      </div>

      <form className="composer" onSubmit={(e) => { e.preventDefault(); type(input); }}>
        <textarea ref={box} value={voice.listening ? voice.heard : input} rows={1} maxLength={2000} autoFocus
          placeholder={voice.listening ? 'Listening' : 'Something spicy under ₹300 in 30 minutes'} aria-label="Message Genie"
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); type(input); } }} />
        {busy ? <button type="button" onClick={() => void stop()}>Stop</button> : <button className="primary" disabled={!input.trim()}>Send</button>}
        <div className="tools">
          {!voice.supported ? <span className="hint">To speak instead of typing, open this page in Chrome, Edge or Safari.</span> : (
            <>
              <button type="button" aria-pressed={voice.listening} disabled={busy} onClick={() => { if (voice.listening) { talking.current = false; voice.stopListening(); } else voice.listen(language); }}>{voice.listening ? 'Stop listening' : 'Speak'}</button>
              <select aria-label="Voice language" value={language} onChange={(e) => setLanguage(e.target.value)}>
                <option value="en-IN">English, Hinglish</option><option value="hi-IN">हिन्दी</option>
              </select>
            </>
          )}
          <label className="choice"><input type="checkbox" checked={aloud} onChange={(e) => { setAloud(e.target.checked); talking.current = false; voice.hush(); }} /> Read replies aloud</label>
          {messages.length > 0 && !busy && <button type="button" className="link" onClick={async () => { await api('/api/chat', undefined, 'DELETE'); setMessages([]); setUpdates([]); }}>Clear chat</button>}
          {voice.problem && <span className="error" role="alert">{voice.problem}</span>}
        </div>
      </form>
    </section>
  );
}
