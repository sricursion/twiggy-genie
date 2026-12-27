'use client';

import { useState } from 'react';
import { splitBill } from '@/lib/split';
import { api, clock, rupees, STATUS_TEXT, type Order } from './api';
import { Split } from './Split';

const STEPS = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'] as const;

export function Timeline({ order }: { order: Pick<Order, 'status' | 'timeline'> }) {
  const at = Object.fromEntries(order.timeline.map((t) => [t.status, t.at]));
  const steps = order.status === 'CANCELLED' ? order.timeline.map((t) => t.status) : STEPS;
  return (
    <ol className="timeline">
      {steps.map((status) => (
        <li key={status} data-done={status in at} aria-current={status === order.status ? 'step' : undefined}>
          {STATUS_TEXT[status]} {at[status] && <time dateTime={at[status]}>{clock(at[status])}</time>}
        </li>
      ))}
    </ol>
  );
}

export function OrderPanel({ orders, onChange }: { orders: Order[]; onChange: () => Promise<void> }) {
  const [error, setError] = useState('');
  const [latest, ...earlier] = orders;
  if (!latest) return null;
  const split = splitBill('You', latest.items);
  async function cancel() {
    setError('');
    try { await api(`/api/orders/${latest.order_id}/cancel`, {}); } catch (e) { setError((e as Error).message); }
    await onChange();
  }
  return (
    <section className="card">
      <h2>Latest order</h2>
      <p>{latest.items.map((i) => `${i.quantity} × ${i.name}`).join(', ')}</p>
      <p className="hint">{latest.restaurant} · {rupees(latest.total)} · {latest.order_id}</p>
      <Timeline order={latest} />
      {split.length > 0 && <Split parts={split} />}
      {latest.can_cancel && <button onClick={cancel}>Cancel order</button>}
      {error && <p className="error" role="alert">{error}</p>}
      <p className="hint">Delivery is simulated and runs faster than real life.</p>
      {earlier.length > 0 && (
        <details>
          <summary>Earlier orders ({earlier.length})</summary>
          <ul className="history">{earlier.map((o) => (
            <li key={o.order_id}>{o.items.map((i) => `${i.quantity} × ${i.name}`).join(', ')} <small>{o.restaurant} · {rupees(o.total)} · {STATUS_TEXT[o.status]}</small></li>
          ))}</ul>
        </details>
      )}
    </section>
  );
}
