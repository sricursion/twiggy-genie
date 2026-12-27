'use client';

import { useCallback, useEffect, useState } from 'react';
import type { viewGroup } from '@/lib/group';
import { api, rupees, STATUS_TEXT } from './api';
import { DishRow } from './Browse';
import { Timeline } from './OrderPanel';
import { Split } from './Split';

type View = Awaited<ReturnType<typeof viewGroup>>;

export function Group({ code }: { code: string }) {
  const [view, setView] = useState<View | null>(null);
  const [name, setName] = useState('');
  const [said, setSaid] = useState('');
  const [error, setError] = useState('');

  const load = useCallback(() => api<View>(`/api/group/${code}`).then(setView, (e) => setError(e.message)), [code]);
  useEffect(() => {
    setName(localStorage.getItem('twiggy-name') ?? '');
    void load();
    const timer = setInterval(load, 4000);
    return () => clearInterval(timer);
  }, [load]);

  async function add(dish: View['dishes'][number]) {
    setSaid('');
    try {
      setView(await api(`/api/group/${code}`, { name, dish_id: dish.dish_id }));
      localStorage.setItem('twiggy-name', name);
      setSaid(`Added ${dish.name}.`);
      setError('');
    } catch (e) { setError((e as Error).message); }
  }

  if (!view) return <main className="group"><p className="brand">Twiggy Genie</p><p>{error || 'Loading the shared order.'}</p></main>;
  const guest = view.host === 'Your friend';
  const total = <p className="sum"><strong>Total</strong> <strong>{rupees(view.total)}</strong></p>;
  return (
    <main className="group">
      <p className="brand">Twiggy Genie</p>
      <h1>{guest ? 'Shared order' : `${view.host}’s order`}{view.restaurant ? ` from ${view.restaurant.name}` : ''}</h1>
      {view.order ? (
        <section className="card">
          <h2>{STATUS_TEXT[view.order.status]}</h2>
          <Timeline order={view.order} />
          {view.split.length ? <Split parts={view.split} /> : <p>{view.items.map((i) => `${i.quantity} × ${i.name}`).join(', ')}</p>}
          {total}
          <p className="hint">This page follows the order by itself.</p>
        </section>
      ) : (
        <>
          <p className="hint">Add what you want. {view.host} checks the cart and confirms the order. Dishes that break {guest ? 'your friend' : view.host}’s diet or allergies are left out.</p>
          <label className="field">Your name<input value={name} onChange={(e) => setName(e.target.value)} maxLength={30} autoComplete="given-name" autoFocus /></label>
          <section className="card">
            <h2>In the cart</h2>
            {view.split.length ? <Split parts={view.split} />
              : view.items.length ? <ul className="history">{view.items.map((i) => <li key={i.name}>{i.quantity} × {i.name}</li>)}</ul>
              : <p className="hint">{view.host} has not picked a restaurant yet. This page updates by itself.</p>}
            {view.total > 0 && total}
          </section>
          <p className={error ? 'error' : 'hint'} role="status">{error || said}</p>
          <ul className="dishes">{view.dishes.map((d) => <DishRow key={d.dish_id} dish={d} onAdd={() => add(d)} />)}</ul>
        </>
      )}
    </main>
  );
}
