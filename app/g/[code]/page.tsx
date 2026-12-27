import type { Metadata } from 'next';
import { Group } from '@/components/Group';

// Shown when the link is pasted into a chat. It says nothing about whose order it is.
const title = 'Add your food to a shared order';
const description = 'Pick a dish, see what everyone owes, and follow the delivery.';
export const metadata: Metadata = { title, description, openGraph: { title, description }, robots: { index: false } };

export default async function Page({ params }: { params: Promise<{ code: string }> }) {
  return <Group code={(await params).code} />;
}
