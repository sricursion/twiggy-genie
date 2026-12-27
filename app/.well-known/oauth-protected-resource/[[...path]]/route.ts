import { forPrograms, originOf, resourceMetadata } from '@/lib/oauth';

const handle = forPrograms(async (request) => resourceMetadata(originOf(request.headers, request.url)));
export { handle as GET, handle as OPTIONS };
