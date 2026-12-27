'use client';

import { useState, type FormEvent } from 'react';
import { api } from './api';
import { ProfileFields, readProfile } from './ProfileFields';

// Public demo accounts, also listed in the README.
const DEMOS = [
  { email: 'asha@demo.twiggy', password: 'twiggy-demo-asha', who: 'Asha', what: 'Vegetarian, allergic to peanut, Bengaluru' },
  { email: 'rohan@demo.twiggy', password: 'twiggy-demo-rohan', who: 'Rohan', what: 'Eats meat, allergic to shellfish, Chennai' },
  { email: 'meera@demo.twiggy', password: 'twiggy-demo-meera', who: 'Meera', what: 'Jain, allergic to gluten, Delhi' },
];

export function Welcome({ cities }: { cities: string[] }) {
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function enter(path: string, body: unknown) {
    setBusy(true);
    setError('');
    try {
      await api(path, body);
      location.reload();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const login = { email: data.get('email'), password: data.get('password') };
    void enter(`/api/auth/${mode}`, mode === 'login' ? login : { ...login, name: data.get('name'), ...readProfile(form) });
  }

  return (
    <main className="welcome">
      <section>
        <p className="brand">Twiggy Genie</p>
        <h1>Say what you feel like eating.</h1>
        <p className="lead">
          Genie finds it, checks it against your diet and allergies, and orders only after you say yes.
          You can also connect Claude, Cursor or any other MCP client to your account.
        </p>
        <button className="primary big" disabled={busy} onClick={() => enter('/api/auth/guest', {})}>Try it as a guest</button>
        <p className="hint">Starts as a vegetarian in Bengaluru with a ₹500 budget. You can change that inside.</p>
        <h2>Or use a demo account</h2>
        <ul className="demos">
          {DEMOS.map(({ who, what, ...login }) => (
            <li key={who}>
              <button disabled={busy} onClick={() => enter('/api/auth/login', login)}><strong>{who}</strong> {what}</button>
            </li>
          ))}
        </ul>
      </section>
      <section className="card">
        <div className="tabs" role="tablist">
          <button role="tab" aria-selected={mode === 'login'} onClick={() => setMode('login')}>Log in</button>
          <button role="tab" aria-selected={mode === 'signup'} onClick={() => setMode('signup')}>Sign up</button>
        </div>
        <form onSubmit={submit}>
          {mode === 'signup' && (
            <label className="field">Name<input name="name" autoComplete="name" required maxLength={60} /></label>
          )}
          <label className="field">Email<input name="email" type="email" autoComplete="email" required /></label>
          <label className="field">Password
            <input name="password" type="password" required minLength={mode === 'signup' ? 8 : undefined}
              autoComplete={mode === 'signup' ? 'new-password' : 'current-password'} />
          </label>
          {mode === 'signup' && <ProfileFields cities={cities} />}
          {error && <p className="error" role="alert">{error}</p>}
          <button className="primary" disabled={busy}>{mode === 'login' ? 'Log in' : 'Create account'}</button>
        </form>
      </section>
    </main>
  );
}
