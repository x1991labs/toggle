import { SETUP_MARKDOWN } from '@/lib/agent-docs';
import { agentTextResponse } from '@/lib/agent-response';

export function GET(req: Request) {
  return agentTextResponse(req, SETUP_MARKDOWN);
}
