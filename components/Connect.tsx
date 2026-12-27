'use client';

import { useEffect, useState } from 'react';
import { api } from './api';

export function Connect({ onClose }: { onClose: () => void }) {
  const [origin, setOrigin] = useState('');
  const [token, setToken] = useState('');
  const [error, setError] = useState('');
  const [copied, setCopied] = useState('');
  useEffect(() => setOrigin(location.origin), []);

  const url = `${origin}/mcp`;
  const shown = token || 'YOUR_TOKEN';
  const snippets = [
    ['Claude Code', `claude mcp add --transport http twiggy ${url} --header "Authorization: Bearer ${shown}"`],
    ['Cursor (.cursor/mcp.json)', JSON.stringify({ mcpServers: { twiggy: { url, headers: { Authorization: `Bearer ${shown}` } } } }, null, 2)],
    ['Claude Desktop (claude_desktop_config.json)', JSON.stringify({ mcpServers: { twiggy: { command: 'npx', args: ['-y', 'mcp-remote', url, '--header', `Authorization:\${TWIGGY_AUTH}`], env: { TWIGGY_AUTH: `Bearer ${shown}` } } } }, null, 2)],
  ];
  async function create() {
    try { setToken((await api('/api/tokens', {})).token); setError(''); } catch (e) { setError((e as Error).message); }
  }
  async function copy(name: string, text: string) {
    await navigator.clipboard.writeText(text);
    setCopied(name);
  }

  return (
    <>
      <h2 id="connect-title">Connect an assistant</h2>
      <p>Any MCP client can order as you. The same rules apply there: your diet, your allergies, and a preview before every order.</p>
      <dl className="totals"><div><dt>Server</dt><dd><code>{url}</code></dd></div><div><dt>Transport</dt><dd>Streamable HTTP</dd></div></dl>
      {token ? <p className="notice">Copy what you need now. The token is shown only once. Treat it like a password.</p>
        : <button className="primary" onClick={create}>Create a token</button>}
      {error && <p className="error" role="alert">{error}</p>}
      {snippets.map(([name, text]) => (
        <div key={name} className="snippet">
          <h3>{name} <button onClick={() => copy(name, text)}>{copied === name ? 'Copied' : 'Copy'}</button></h3>
          <pre>{text}</pre>
        </div>
      ))}
      <div className="actions"><button onClick={onClose}>Close</button></div>
    </>
  );
}
