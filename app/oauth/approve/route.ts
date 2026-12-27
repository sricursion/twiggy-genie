import { signedIn } from '@/lib/http';
import { decide } from '@/lib/oauth';

export const POST = signedIn(decide, { assistants: false });
