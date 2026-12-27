'use client';

import { useCallback, useEffect, useState } from 'react';
import { api, rupees, type DishItem } from './api';
import { DishRow } from './Browse';

interface GroupView {
  host: string;
  restaurant: { name: string; cuisine: string; is_open: boolean } | null;
  dishes: DishItem[];
  items: { dish_id: string; name: string; quantity: number; line_total: number; added_by: string | null }[];
  total: number;
}

export function Group({ code }: { code: string }) {
  const [view, setView] = useState<GroupView | null>(null);
  const [name, setName] = useState('');
  const [error, setError] = useState('');

  const load = useCallback(() => api<GroupView>(`/api/group/${code}`).then((v) => setView(v), (e) => setError(e.message)), [code]);
  useEffect(() => {
    void load();
    const timer = setInterval(load, 8000);
    return () => clearInterval(timer);
  }, [load]);

  async function add(dish: DishItem) {
    try { setView(await api(`/api/group/${code}`, { name, dish_id: dish.dish_id })); setError(''); } catch (e) { setError((e as Error).message); }
  }

  return (
    <main className="group">
      <p className="brand">Twiggy Genie</p>
      {!view ? <p>{error || 'Loading the shared order.'}</p> : (
        <>
          <h1>{view.host === 'Your friend' ? 'Shared order' : `${view.host}’s order`}{view.restaurant ? ` from ${view.restaurant.name}` : ''}</h1>
          <p className="hint">Add what you want. {view.host} checks the cart and confirms the order. Dishes that break {view.host === 'Your friend' ? 'your friend' : view.host}’s diet or allergies are left out.</p>
          <label className="field">Your name<input value={name} onChange={(e) => setName(e.target.value)} maxLength={30} autoComplete="given-name" autoFocus /></label>
          {error && <p className="error" role="alert">{error}</p>}
          <section className="card">
            <h2>In the cart</h2>
            {view.items.length ? <ul className="history">{view.items.map((i) => <li key={i.dish_id}>{i.quantity} × {i.name}, {rupees(i.line_total)} {i.added_by && <small>added by {i.added_by}</small>}</li>)}</ul>
              : <p className="hint">{view.host} has not picked a restaurant yet. This page updates by itself.</p>}
            {view.total > 0 && <p><strong>Total {rupees(view.total)}</strong></p>}
          </section>
          <ul className="dishes">{view.dishes.map((d) => <DishRow key={d.dish_id} dish={d} onAdd={() => add(d)} />)}</ul>
        </>
      )}
    </main>
  );
}
