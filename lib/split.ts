/** In a group order, how many of a line each friend asked for. The rest is the owner's. */
export type Share = { name: string; quantity: number };

interface Line { name: string; quantity: number; unit_price: number; added_by?: Share[] | null }
export interface Part { name: string; dishes: string[]; total: number }

/** What each person asked for and what it costs. Empty when nobody else joined. */
export function splitBill(owner: string, lines: Line[]): Part[] {
  const mine: Part = { name: owner, dishes: [], total: 0 };
  const friends = new Map<string, Part>();
  for (const line of lines) {
    let left = line.quantity;
    const charge = (part: Part, quantity: number) => {
      part.dishes.push(`${quantity} × ${line.name}`);
      part.total += quantity * line.unit_price;
      left -= quantity;
    };
    for (const { name, quantity } of line.added_by ?? []) {
      const key = name.toLowerCase();
      if (!friends.has(key)) friends.set(key, { name, dishes: [], total: 0 });
      charge(friends.get(key)!, quantity);
    }
    if (left > 0) charge(mine, left);
  }
  if (!friends.size) return [];
  return mine.dishes.length ? [mine, ...friends.values()] : [...friends.values()];
}

/** Shares after a line changes to `total`. The owner's own portions are taken away first. */
export function nextShares(before: Share[], total: number, friend?: string, added = 0): Share[] {
  const shares = before.map((s) => ({ ...s }));
  if (friend) {
    const known = shares.find((s) => s.name.toLowerCase() === friend.toLowerCase());
    if (known) known.quantity += added;
    else shares.push({ name: friend, quantity: added });
  }
  let left = total;
  for (const share of shares) {
    share.quantity = Math.min(share.quantity, left);
    left -= share.quantity;
  }
  return shares.filter((s) => s.quantity > 0);
}
