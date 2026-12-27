import { forPrograms, register } from '@/lib/oauth';

const handle = forPrograms(register, 201);
export { handle as POST, handle as OPTIONS };
