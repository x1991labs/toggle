import { CURSOR_RULES_MDC } from '@/lib/agent-rules';
import { agentTextResponse } from '@/lib/agent-response';

/** The repo rules as a Cursor project rule: save as .cursor/rules/toggle.mdc. */
export function GET(req: Request) {
  return agentTextResponse(req, CURSOR_RULES_MDC);
}
