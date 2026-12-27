'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { api, label, rupees, type Cart, type DishItem, type RestaurantItem } from './api';
import { VegMark } from './VegMark';

const CUISINES = ['Biryani', 'Chinese', 'Desserts', 'Healthy', 'North Indian', 'Seafood', 'South Indian', 'Street Food'];

interface Results { restaurants: RestaurantItem[]; alternatives?: RestaurantItem[]; outside_limits?: RestaurantItem[]; total_matching_dishes: number; message?: string }
interface Menu { restaurant: RestaurantItem; dishes: DishItem[]; blocked_dishes: { dish_id: string; name: string; reason: string }[]; message?: string }

export function DishRow({ dish, quantity, onAdd }: { dish: DishItem; quantity?: number; onAdd: () => void }) {
  return (
    <li className="dish">
      <VegMark type={dish.veg_type} />
      <div>
        <strong>{dish.name}</strong>
        <small>
          {[`spice ${dish.spice_level}/5`, `rated ${dish.rating}`, dish.eta_minutes !== null && `${dish.eta_minutes} min`,
            dish.allergens.length ? `contains ${dish.allergens.map(label).join(', ')}` : 'no listed allergens']
            .filter(Boolean).join(' · ')}
        </small>
      </div>
      <span className={dish.over_budget ? 'price over' : 'price'} title={dish.over_budget ? 'Over your budget' : undefined}>{rupees(dish.price)}</span>
      <button onClick={onAdd} aria-label={`Add ${dish.name}, ${rupees(dish.price)}`}>{quantity ? `Add (${quantity})` : 'Add'}</button>
    </li>
  );
}

export function Browse({ cart, onCart }: { cart: Cart | null; onCart: (cart: Cart) => void }) {
  const form = useRef<HTMLFormElement>(null);
  const [results, setResults] = useState<Results | null>(null);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [error, setError] = useState('');

  const search = useCallback(async () => {
    const params = new URLSearchParams();
    for (const [key, value] of new FormData(form.current!)) if (value) params.set(key, String(value));
    params.set('limit', '20');
    try {
      setResults(await api(`/api/restaurants?${params}`));
      setError('');
    } catch (e) { setError((e as Error).message); }
  }, []);
  useEffect(() => { void search(); }, [search]);

  async function openMenu(id: string) {
    try { setMenu(await api(`/api/restaurants/${id}/menu`)); setError(''); } catch (e) { setError((e as Error).message); }
  }
  async function add(dish: DishItem, replace = false) {
    setError('');
    try {
      onCart(await api('/api/cart', { dish_id: dish.dish_id, replace_cart: replace }));
    } catch (e: any) {
      if (e.code === 'DIFFERENT_RESTAURANT' && confirm(`${e.message} Empty the cart and start with ${dish.name}?`)) return add(dish, true);
      if (e.code !== 'DIFFERENT_RESTAURANT') setError(e.message);
    }
  }
  const quantity = (id: string) => cart?.items.find((i) => i.dish_id === id)?.quantity;

  if (menu) {
    return (
      <section className="browse">
        <button onClick={() => setMenu(null)}>Back to search</button>
        <h2>{menu.restaurant.name}</h2>
        <p className="hint">{[menu.restaurant.cuisine, `rated ${menu.restaurant.rating}`, menu.restaurant.is_open ? `open ${menu.restaurant.open_hours}` : 'closed now',
          menu.restaurant.distance_km !== null && `${menu.restaurant.distance_km} km away`].filter(Boolean).join(' · ')}</p>
        {menu.message && <p className="error">{menu.message}</p>}
        {error && <p className="error" role="alert">{error}</p>}
        <ul className="dishes">{menu.dishes.map((d) => <DishRow key={d.dish_id} dish={d} quantity={quantity(d.dish_id)} onAdd={() => add(d)} />)}</ul>
        {menu.blocked_dishes.length > 0 && (
          <details>
            <summary>{menu.blocked_dishes.length} dishes you cannot order</summary>
            <ul className="blocked">{menu.blocked_dishes.map((d) => <li key={d.dish_id}>{d.reason}</li>)}</ul>
          </details>
        )}
      </section>
    );
  }

  const list = (items: RestaurantItem[]) => items.map((r) => (
    <article key={r.restaurant_id}>
      <h3><button className="link" onClick={() => openMenu(r.restaurant_id)}>{r.name}</button>
        <small>{[r.cuisine, `rated ${r.rating}`, r.travel_minutes !== null && `${r.travel_minutes} min ride`].filter(Boolean).join(' · ')}</small></h3>
      <ul className="dishes">{r.dishes.map((d) => <DishRow key={d.dish_id} dish={d} quantity={quantity(d.dish_id)} onAdd={() => add(d)} />)}</ul>
    </article>
  ));
  return (
    <section className="browse">
      <form ref={form} className="filters" onSubmit={(e) => { e.preventDefault(); void search(); }} onChange={(e) => (e.target as HTMLElement).tagName === 'SELECT' && void search()}>
        <input name="query" type="search" placeholder="Dish or restaurant" aria-label="Dish or restaurant" maxLength={100} />
        <select name="cuisine" aria-label="Cuisine"><option value="">Any cuisine</option>{CUISINES.map((c) => <option key={c}>{c}</option>)}</select>
        <select name="veg_only" aria-label="Veg only"><option value="">Veg and non-veg</option><option value="true">Veg only</option></select>
        <select name="max_price" aria-label="Highest price"><option value="">Any price</option>{[150, 250, 350, 500].map((p) => <option key={p} value={p}>Up to ₹{p}</option>)}</select>
        <select name="min_rating" aria-label="Lowest rating"><option value="">Any rating</option>{[3.5, 4, 4.5].map((r) => <option key={r} value={r}>{r} and up</option>)}</select>
        <select name="max_eta_minutes" aria-label="Delivery time"><option value="">Any time</option>{[25, 30, 40].map((t) => <option key={t} value={t}>Within {t} min</option>)}</select>
        <select name="sort_by" aria-label="Sort by"><option value="rating">Best rated</option><option value="price">Cheapest</option><option value="eta">Fastest</option></select>
        <button>Search</button>
      </form>
      {error && <p className="error" role="alert">{error}</p>}
      {results?.message && <p className="notice">{results.message}</p>}
      {results && results.total_matching_dishes > 0 && <p className="hint">{results.total_matching_dishes} dishes you can eat</p>}
      {results && list(results.restaurants)}
      {results?.alternatives && results.alternatives.length > 0 && <><h2>Alternatives</h2>{list(results.alternatives)}</>}
      {results?.outside_limits && <><h2>Outside your limits</h2>{list(results.outside_limits)}</>}
    </section>
  );
}
