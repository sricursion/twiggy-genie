import { signedIn } from '@/lib/http';
import { suggestions } from '@/lib/suggest';

export const GET = signedIn((user) => suggestions(user));
