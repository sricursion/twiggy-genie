'use client';

import { useEffect, useState } from 'react';
import { splitBill } from '@/lib/split';
import { api, rupees, type Cart, type Preview } from './api';
import { Split } from './Split';
import { VegMark } from './VegMark';

/** The cart, and a way to order that does not involve a language model. */
export function CartPanel({ cart, onCart, onRefresh }: { cart: Cart | null; onCart: (cart: Cart) => void; onRefresh: () => Promise<void> }) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [again, setAgain] = useState<{ code: string; message: string } | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState('');
  const [copied, setCopied] = useState(false);

  const fingerprint = JSON.stringify(cart?.items.map((i) => [i.dish_id, i.quantity]));
  useEffect(() => {
    setPreview(null);
    setAgain(null);
    setError('');
    // A link ends with the order it was made for.
    void api<{ url: string | null }>('/api/group').then((r) => setLink(r.url ?? ''), () => {});
  }, [fingerprint]);

  // Friends add dishes from their own phones, so look again while a link is out.
  useEffect(() => {
    if (!link) return;
    const timer = setInterval(() => void onRefresh().catch(() => {}), 4000);
    return () => clearInterval(timer);
  }, [link]); // eslint-disable-line react-hooks/exhaustive-deps

  async function act(work: () => Promise<void>) {
    setBusy(true);
    setError('');
    try { await work(); } catch (e: any) {
      if (e.code === 'ACK_REQUIRED') setAgain({ code: e.details.acknowledgement_code, message: e.message });
      else { setError(e.message); setPreview(null); setAgain(null); }
    }
    setBusy(false);
  }
  const change = (body: object) => act(async () => onCart(await api('/api/cart', body)));
  const review = () => act(async () => setPreview(await api('/api/orders/preview', {})));
  const place = () => act(async () => {
    await api('/api/orders', { confirmation_id: preview!.confirmation_id, acknowledgement_code: again?.code });
    setPreview(null);
    setAgain(null);
    await onRefresh();
  });
  const share = () => act(async () => { setLink((await api('/api/group', {})).url); setCopied(false); });

  const split = splitBill('You', cart?.items ?? []);
  return (
    <section className="card cart">
      <h2>Cart</h2>
      {!cart?.items.length ? <p className="hint">Empty. Tell Genie what you want, or pick from the menu.</p> : (
        <>
          <p className="hint">{cart.restaurant?.name}</p>
          <ul className="lines">
            {cart.items.map((item) => (
              <li key={item.dish_id}>
                <VegMark type={item.veg_type} />
                <span>{item.name}</span>
                <span className="stepper">
                  <button disabled={busy} aria-label={`One less ${item.name}`} onClick={() => change({ dish_id: item.dish_id, mode: 'set', quantity: item.quantity - 1 })}>−</button>
                  <output aria-label={`Quantity of ${item.name}`}>{item.quantity}</output>
                  <button disabled={busy} aria-label={`One more ${item.name}`} onClick={() => change({ dish_id: item.dish_id })}>+</button>
                </span>
                <span className="price">{rupees(item.line_total)}</span>
              </li>
            ))}
          </ul>
          {split.length > 0 && <Split parts={split} />}
          <dl className="totals">
            <div><dt>Total</dt><dd>{rupees(cart.total)}</dd></div>
            {cart.eta_minutes !== null && <div><dt>Arrives in</dt><dd>about {cart.eta_minutes} min</dd></div>}
            <div><dt>To</dt><dd>{cart.delivery_address}</dd></div>
          </dl>
          {cart.over_budget_by > 0 && <p className="notice">{rupees(cart.over_budget_by)} over your budget of {rupees(cart.budget!)}.</p>}
          {cart.warnings.map((w) => <p key={w} className="notice">{w}</p>)}
          {!preview && <button className="primary wide" disabled={busy} onClick={review}>Review order</button>}
          {preview && !again && (
            <div className="confirm">
              <p>Nothing is ordered yet. Place this order for <strong>{rupees(preview.total)}</strong>?</p>
              <div className="actions">
                <button className="primary" disabled={busy} onClick={place} autoFocus>Place order</button>
                <button onClick={() => setPreview(null)}>Not yet</button>
              </div>
            </div>
          )}
          {preview && again && (
            <div className="confirm" role="alert">
              <p>{again.message} Order anyway?</p>
              <div className="actions">
                <button className="primary" disabled={busy} onClick={place}>Yes, order for {rupees(preview.total)}</button>
                <button onClick={() => { setPreview(null); setAgain(null); }}>No</button>
              </div>
            </div>
          )}
        </>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="share">
        {link ? (
          <>
            <label className="field">Friends can add dishes with this link<input readOnly value={link} onFocus={(e) => e.currentTarget.select()} /></label>
            <p className="actions">
              <button onClick={() => void navigator.clipboard?.writeText(link).then(() => setCopied(true))}>{copied ? 'Copied' : 'Copy link'}</button>
              <a className="button" href={`https://wa.me/?text=${encodeURIComponent(`Add your food to my order: ${link}`)}`} target="_blank" rel="noreferrer">Send on WhatsApp</a>
            </p>
          </>
        ) : <button className="link" disabled={busy} onClick={share}>Order together: get a link for friends</button>}
      </div>
    </section>
  );
}
