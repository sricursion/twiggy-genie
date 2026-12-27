import { forPrograms, originOf, serverMetadata } from '@/lib/oauth';

const handle = forPrograms(async (request) => serverMetadata(originOf(request.headers, request.url)));
export { handle as GET, handle as OPTIONS };
