import type { viewCart } from '@/lib/cart';
import type { OrderView, previewOrder } from '@/lib/orders';

export type Cart = Awaited<ReturnType<typeof viewCart>>;
export type Preview = Awaited<ReturnType<typeof previewOrder>>;
export type Order = OrderView;
export interface DishItem {
  dish_id: string; name: string; price: number; veg_type: 'veg' | 'egg' | 'nonveg'; jain_friendly: boolean;
  spice_level: number; allergens: string[]; rating: number; eta_minutes: number | null; over_budget?: boolean;
}
export interface RestaurantItem {
  restaurant_id: string; name: string; cuisine: string; rating: number; is_open: boolean; open_hours: string;
  distance_km: number | null; travel_minutes: number | null; matching_dishes: number; dishes: DishItem[];
}

export class ApiError extends Error {
  constructor(readonly code: string, message: string, readonly details: Record<string, any>) {
    super(message);
  }
}

export async function api<T = any>(path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST'): Promise<T> {
  const response = await fetch(path, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).catch(() => null);
  if (!response) throw new ApiError('OFFLINE', 'No connection. Check your internet and try again.', {});
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new ApiError(data.error?.code ?? 'FAILED', data.error?.message ?? 'Something went wrong. Try again.', data.error ?? {});
  }
  return data;
}

export const rupees = (amount: number) => `₹${amount.toLocaleString('en-IN')}`;
export const label = (tag: string) => tag.replaceAll('_', ' ');
export const clock = (iso: string) =>
  new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });

export const STATUS_TEXT: Record<Order['status'], string> = {
  PLACED: 'Placed',
  ACCEPTED: 'Accepted by the restaurant',
  PREPARING: 'Being cooked',
  OUT_FOR_DELIVERY: 'Out for delivery',
  DELIVERED: 'Delivered',
  CANCELLED: 'Cancelled',
};
