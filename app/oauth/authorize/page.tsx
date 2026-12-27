import { headers } from 'next/headers';
import { Welcome } from '@/components/Welcome';
import { ToolError } from '@/lib/errors';
import { checkAsked, originOf, type Asked } from '@/lib/oauth';
import { servedCities } from '@/lib/profile';
import { currentUser } from '@/lib/session';

export const dynamic = 'force-dynamic';

const PASSED_ON = ['client_id', 'redirect_uri', 'response_type', 'code_challenge', 'code_challenge_method', 'resource', 'state'];

/** An assistant such as claude.ai sends the user here to connect. */
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const query = await searchParams;
  const asked: Asked = Object.fromEntries(PASSED_ON.map((key) => [key, [query[key]].flat()[0]]));
  let client, back;
  try {
    ({ client, back } = await checkAsked(asked, originOf(await headers())));
  } catch (error) {
    if (!(error instanceof ToolError)) throw error;
    return <main className="consent"><p className="brand">Twiggy Genie</p><h1>This did not work</h1><p className="error" role="alert">{error.message} {error.next}</p></main>;
  }
  const user = await currentUser();
  if (!user) return <Welcome cities={(await servedCities()).map((c) => c.name)} />;
  const { protocol, host } = new URL(back);
  return (
    <main className="consent">
      <p className="brand">Twiggy Genie</p>
      <h1>Let {client.name} order for you?</h1>
      <p>You are signed in as <strong>{user.name}</strong>{user.email && ` (${user.email})`}. After this you go to <strong>{/^https?:$/.test(protocol) ? host : `${protocol}//`}</strong>. If you did not start this there, press Cancel.</p>
      <p>It can search, fill your cart, order and see your orders. Your diet, allergies and the preview before each order still apply. It cannot change your profile. You can cut it off at any time under Connect an assistant.</p>
      <form method="post" action="/oauth/approve" className="actions">
        {PASSED_ON.map((key) => asked[key] !== undefined && <input key={key} type="hidden" name={key} value={asked[key]} />)}
        <button className="primary" name="decision" value="allow">Allow</button>
        <button name="decision" value="deny">Cancel</button>
      </form>
    </main>
  );
}
