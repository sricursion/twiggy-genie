import type { Part } from '@/lib/split';
import { rupees } from './api';

/** Who asked for what in a group order, and what each part costs. */
export function Split({ parts }: { parts: Part[] }) {
  return (
    <dl className="split">
      {parts.map((p) => <div key={p.name}><dt>{p.name} <small>{p.dishes.join(', ')}</small></dt><dd>{rupees(p.total)}</dd></div>)}
    </dl>
  );
}
