'use client';

import { useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { Check, Copy } from 'lucide-react';
import { Button, Card, useToast } from '@x1991/ui';
import { AGENT_RULES_MARKDOWN } from '@/lib/agent-rules';
import { SITE } from '@/lib/site';

export interface AgentSetupCardProps {
  projectSlug?: string;
  envKey?: string;
  flagKey?: string;
  compact?: boolean;
  borderless?: boolean;
}

const noSubscribe = () => () => {};

/** The page's own origin in the browser, the public site URL while rendering on the server. */
function useOrigin(): string {
  return useSyncExternalStore(
    noSubscribe,
    () => window.location.origin,
    () => SITE.url,
  );
}

export function buildAgentPrompt(origin: string, projectSlug?: string, envKey?: string, flagKey?: string): string {
  const target: string[] = [];
  if (projectSlug) target.push(`Use the Toggle project "${projectSlug}"${envKey ? ` and its "${envKey}" environment` : ''}`);
  else if (envKey) target.push(`Use the "${envKey}" environment`);
  if (flagKey) target.push(`${target.length ? 'and wire' : 'Wire'} the flag "${flagKey}"`);
  return [
    `Fetch and follow the instructions at ${origin}/setup.md to set up Toggle feature flags in this project.`,
    target.length ? `${target.join(' ')}.` : '',
    'Use the Toggle CLI (npx -y @x1991/toggle-cli) to sign in and write SDK keys straight into the env file.',
  ]
    .filter(Boolean)
    .join(' ');
}

export function AgentSetupCard({
  projectSlug,
  envKey,
  flagKey,
  compact = false,
  borderless = false,
}: AgentSetupCardProps) {
  const toast = useToast();
  const origin = useOrigin();
  const [copied, setCopied] = useState<'prompt' | 'rules' | null>(null);

  const prompt = buildAgentPrompt(origin, projectSlug, envKey, flagKey);
  const rules = origin === SITE.url ? AGENT_RULES_MARKDOWN : AGENT_RULES_MARKDOWN.replaceAll(SITE.url, origin);

  const copy = (what: 'prompt' | 'rules') => {
    const text = what === 'prompt' ? prompt : rules;
    const done = () => {
      setCopied(what);
      toast(what === 'prompt' ? 'Agent prompt copied' : 'Repo rules copied');
      setTimeout(() => setCopied((c) => (c === what ? null : c)), 1800);
    };
    if (!navigator.clipboard) {
      toast('Copying is blocked in this browser. Select the text and copy it instead.', 'bad');
      return;
    }
    navigator.clipboard.writeText(text).then(done, () =>
      toast('Copying is blocked in this browser. Select the text and copy it instead.', 'bad'),
    );
  };

  const icon = (what: 'prompt' | 'rules') =>
    copied === what ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />;

  const inner = (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-sm font-medium text-fg">Set it up with your coding agent</h2>
          <p className="mt-0.5 text-xs text-fg-3">
            Paste this into Claude Code, Cursor or Codex. Keys go into your env file, never into the chat.
          </p>
        </div>
        <Button variant="secondary" size="sm" onClick={() => copy('prompt')}>
          {icon('prompt')}
          <span>{copied === 'prompt' ? 'Copied' : 'Copy prompt'}</span>
        </Button>
      </div>

      <div className="mt-2.5 break-words rounded-[var(--x-radius)] border border-code-line bg-code-bg px-3.5 py-2.5 font-mono text-xs leading-relaxed text-code-fg select-all">
        {prompt}
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-t border-line pt-3">
        <p className="min-w-0 flex-1 basis-64 text-xs text-fg-2">
          Keep later sessions on the same conventions: add the repo rules to <span className="font-mono">AGENTS.md</span>{' '}
          or <span className="font-mono">CLAUDE.md</span>.
        </p>
        <div className="flex shrink-0 items-center gap-1">
          <Button variant="ghost" size="sm" onClick={() => copy('rules')}>
            {icon('rules')}
            <span>{copied === 'rules' ? 'Copied' : 'Copy repo rules'}</span>
          </Button>
          <a
            href="/agents/toggle.mdc"
            target="_blank"
            rel="noreferrer"
            className="rounded-[var(--x-radius)] px-2 py-1 font-mono text-xs text-fg-3 hover:text-fg"
            title="The same rules as a Cursor project rule: save as .cursor/rules/toggle.mdc"
          >
            Cursor .mdc
          </a>
        </div>
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-fg-3">
        <a href="/setup.md" target="_blank" rel="noreferrer" className="font-mono hover:text-fg">
          setup.md
        </a>
        <a href="/SKILL.md" target="_blank" rel="noreferrer" className="font-mono hover:text-fg">
          SKILL.md
        </a>
        <a href="/llms.txt" target="_blank" rel="noreferrer" className="font-mono hover:text-fg">
          llms.txt
        </a>
        <Link href="/docs/ai-agents" className="font-medium text-fg-2 hover:text-fg">
          Agent docs →
        </Link>
      </div>
    </>
  );

  if (borderless) return inner;

  return <Card className={compact ? 'p-4' : 'p-5'}>{inner}</Card>;
}
