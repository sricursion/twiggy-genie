import { exchange, forPrograms } from '@/lib/oauth';

const handle = forPrograms(exchange);
export { handle as POST, handle as OPTIONS };
