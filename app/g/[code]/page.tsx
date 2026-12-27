import { Group } from '@/components/Group';

export default async function Page({ params }: { params: Promise<{ code: string }> }) {
  return <Group code={(await params).code} />;
}
