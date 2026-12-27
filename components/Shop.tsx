'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { Profile } from '@/lib/policy';
import { api, label, rupees, type Cart, type Order } from './api';
import { Browse } from './Browse';
import { CartPanel } from './CartPanel';
import { Chat } from './Chat';
import { Connect } from './Connect';
import { OrderPanel } from './OrderPanel';
import { ProfileFields, readProfile } from './ProfileFields';

type View = 'chat' | 'browse' | 'cart';
const DIET: Record<Profile['diet'], string> = { veg: 'Vegetarian', jain: 'Jain', eggetarian: 'Eggetarian', nonveg: 'Non-veg' };

export function Shop({ user: initial, cities }: { user: Profile; cities: string[] }) {
  const [user, setUser] = useState(initial);
  const [view, setView] = useState<View>('chat');
  const [cart, setCart] = useState<Cart | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);
  const [saveError, setSaveError] = useState('');
  const [removed, setRemoved] = useState<string[]>([]);
  const profileDialog = useRef<HTMLDialogElement>(null);
  const connectDialog = useRef<HTMLDialogElement>(null);

  const refresh = useCallback(async () => {
    const [nextCart, list, profile] = await Promise.all([
      api<Cart>('/api/cart'), api<{ orders: Order[] }>('/api/orders'), api<{ user: Profile }>('/api/profile')]);
    setCart(nextCart);
    setOrders(list.orders);
    // Genie can add an allergy the user mentions, so the profile can change without the form.
    setUser((now) => (now.profile_version === profile.user.profile_version ? now : profile.user));
  }, []);
  useEffect(() => {
    void refresh().catch(() => {});
    // Friends can add dishes from a shared link while this page is open.
    const again = () => document.visibilityState === 'visible' && void refresh().catch(() => {});
    const timer = setInterval(again, 15_000);
    document.addEventListener('visibilitychange', again);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', again); };
  }, [refresh]);

  // The server pushes each status change of the running order.
  const running = orders[0] && orders[0].next_status ? orders[0].order_id : null;
  useEffect(() => {
    if (!running) return;
    const source = new EventSource(`/api/orders/${running}/events`);
    source.addEventListener('order', (event) => {
      const order: Order = JSON.parse(event.data);
      setOrders((list) => list.map((o) => (o.order_id === order.order_id ? order : o)));
      if (!order.next_status) source.close();
    });
    return () => source.close();
  }, [running]);

  async function saveProfile(form: HTMLFormElement) {
    setSaveError('');
    try {
      const { user: saved, removed_from_cart } = await api('/api/profile', readProfile(form), 'PATCH');
      setUser(saved);
      setRemoved(removed_from_cart);
      profileDialog.current?.close();
      await refresh();
    } catch (e) {
      setSaveError((e as Error).message);
    }
  }

  const avoid = [...user.allergens.map(label), ...user.other_allergens];
  const summary = [DIET[user.diet], avoid.length ? `no ${avoid.join(', ')}` : 'no allergies', user.city,
    user.budget ? `${rupees(user.budget)} budget` : 'no budget set'].join(' · ');

  return (
    <div className="shop" data-view={view}>
      <header>
        <p className="brand">Twiggy Genie</p>
        <nav aria-label="Main">
          <button aria-pressed={view === 'chat'} onClick={() => setView('chat')}>Chat</button>
          <button aria-pressed={view === 'browse'} onClick={() => setView('browse')}>Menu</button>
          <button aria-pressed={view === 'cart'} className="narrow" onClick={() => setView('cart')}>
            Cart{cart?.item_count ? ` (${cart.item_count})` : ''}
          </button>
        </nav>
        <button className="profile" title="Edit your profile" onClick={() => profileDialog.current?.showModal()}>
          <strong>{user.name}</strong> <span>{summary}</span>
        </button>
        <button onClick={() => connectDialog.current?.showModal()}>Connect<span className="wide-only"> an assistant</span></button>
        <button onClick={async () => { await api('/api/auth/logout', {}); location.reload(); }}>Log out</button>
      </header>

      <main>
        <div className="main" hidden={view === 'browse'}>
          <Chat user={user} orders={orders} cart={cart} onChange={refresh} />
        </div>
        {view === 'browse' && <div className="main"><Browse key={user.profile_version} cart={cart} onCart={setCart} /></div>}
      </main>
      <aside aria-label="Cart and orders">
        {removed.length > 0 && <p className="notice" role="status">Taken out of your cart, because your profile rules it out: {removed.join(', ')}.</p>}
        <CartPanel cart={cart} onCart={setCart} onRefresh={refresh} />
        <OrderPanel orders={orders} onChange={refresh} />
      </aside>

      <dialog ref={profileDialog} aria-labelledby="profile-title">
        <form key={user.profile_version} onSubmit={(e) => { e.preventDefault(); void saveProfile(e.currentTarget); }}>
          <h2 id="profile-title">Your profile</h2>
          <p className="hint">Every dish is checked against this on the server, whether you order here or from another assistant.</p>
          <ProfileFields cities={cities} user={user} />
          {saveError && <p className="error" role="alert">{saveError}</p>}
          <div className="actions">
            <button className="primary">Save</button>
            <button type="button" onClick={() => profileDialog.current?.close()}>Cancel</button>
          </div>
        </form>
      </dialog>
      <dialog ref={connectDialog} aria-labelledby="connect-title">
        <Connect onClose={() => connectDialog.current?.close()} />
      </dialog>
    </div>
  );
}
