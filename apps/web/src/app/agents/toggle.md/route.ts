import { AGENT_RULES_MARKDOWN } from '@/lib/agent-rules';
import { agentTextResponse } from '@/lib/agent-response';

/** Repo rules to paste into AGENTS.md or CLAUDE.md. */
export function GET(req: Request) {
  return agentTextResponse(req, AGENT_RULES_MARKDOWN);
}
