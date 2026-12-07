'use client';

import { useState, type ReactNode } from 'react';
import Link from 'next/link';
import { Check, Copy } from 'lucide-react';
import { useToast } from '@x1991/ui';
import { SITE } from '@/lib/site';

type EditorTab = 'ts' | 'react' | 'openfeature' | 'agent';

const CODE_BY_TAB: Record<Exclude<EditorTab, 'agent'>, { filename: string; code: string }> = {
  ts: {
    filename: 'checkout.ts',
    code: `import { createToggleClient } from '@x1991/toggle-sdk';

const toggle = createToggleClient({
  sdkKey: process.env.TOGGLE_SDK_KEY!,
});
await toggle.ready();

const showV2 = toggle.bool('new-checkout', false, {
  key: user.id,
  attributes: { plan: user.plan },
});`,
  },
  react: {
    filename: 'checkout-page.tsx',
    code: `'use client';
import { useFlag } from '@x1991/toggle-sdk/react';

export function Checkout() {
  const showV2 = useFlag('new-checkout', false);
  return showV2 ? <ExpressCheckout /> : <ClassicCheckout />;
}`,
  },
  openfeature: {
    filename: 'feature-provider.ts',
    code: `import { OpenFeature } from '@openfeature/server-sdk';
import { createToggleClient } from '@x1991/toggle-sdk';
import { ToggleOpenFeatureProvider } from '@x1991/toggle-sdk/openfeature';

const client = createToggleClient({ sdkKey: process.env.TOGGLE_SDK_KEY! });
await OpenFeature.setProviderAndWait(new ToggleOpenFeatureProvider(client));

const enabled = await OpenFeature.getClient().getBooleanValue('new-checkout', false);`,
  },
};

const AGENT_PROMPTS = [
  {
    label: 'Install Toggle in this repo',
    prompt: `Fetch and follow the instructions at ${SITE.url}/setup.md to install Toggle feature flags and wire my SDK key.`,
  },
  {
    label: 'Wrap checkout in a 25% flag',
    prompt: `Using Toggle (${SITE.url}/setup.md), wrap our new checkout component in the "new-checkout" flag defaulting to false.`,
  },
  {
    label: 'Verify my SDK key works',
    prompt: `Follow ${SITE.url}/setup.md and call /api/v1/sdk/verify to confirm my Toggle SDK key and compiled ruleset work.`,
  },
] as const;

const TOKEN_RX =
  /(\/\/[^\n]*|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`|\b(?:import|from|const|let|await|export|function|return|if|else|true|false|null|new)\b|\b[a-zA-Z_]\w*(?=\()|\b\d+(?:\.\d+)?\b)/g;

function highlightLine(line: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  const rx = new RegExp(TOKEN_RX.source, 'g');
  while ((m = rx.exec(line)) !== null) {
    if (m.index > last) {
      out.push(
        <span key={`p-${last}`} className="text-code-fg">
          {line.slice(last, m.index)}
        </span>,
      );
    }
    const tok = m[0];
    let cls = 'text-code-fg';
    if (tok.startsWith('//')) cls = 'text-code-muted';
    else if (tok.startsWith("'") || tok.startsWith('"') || tok.startsWith('`')) cls = 'text-code-string';
    else if (/^(import|from|const|let|await|export|function|return|if|else|true|false|null|new)$/.test(tok)) {
      cls = 'text-code-key';
    } else if (/^\d/.test(tok)) cls = 'text-code-string';

    out.push(
      <span key={`t-${m.index}`} className={cls}>
        {tok}
      </span>,
    );
    last = m.index + tok.length;
  }
  if (last < line.length) {
    out.push(
      <span key={`e-${last}`} className="text-code-fg">
        {line.slice(last)}
      </span>,
    );
  }
  return out.length ? out : [<span key="sp">&nbsp;</span>];
}

export function EditorAndSdk() {
  const toast = useToast();
  const [tab, setTab] = useState<EditorTab>('ts');
  const [promptIdx, setPromptIdx] = useState(0);
  const [copied, setCopied] = useState(false);

  const activePrompt = AGENT_PROMPTS[promptIdx] ?? AGENT_PROMPTS[0]!;
  const copyValue = tab === 'agent' ? activePrompt.prompt : CODE_BY_TAB[tab].code;

  const handleCopy = (value: string, label: string) => {
    void navigator.clipboard?.writeText(value);
    setCopied(true);
    toast(`${label} copied`);
    setTimeout(() => setCopied(false), 1600);
  };

  return (
    <section className="grid items-center gap-10 lg:grid-cols-12">
      {/* Left 5 cols: Human pitch + AI agent prompt chips */}
      <div className="space-y-5 lg:col-span-5">
        <h2 className="text-3xl font-semibold leading-[1.12] tracking-[-0.025em] text-fg">
          Adding it to your app. <span className="text-fg-3">Install the SDK and ask for a flag. That’s it.</span>
        </h2>
        <p className="max-w-[46ch] text-md leading-relaxed text-fg-2">
          If you work with a coding agent, pick a task below and paste the prompt. It reads our setup guide and does
          the wiring, and it won’t ask you to paste keys into the chat.
        </p>

        <div className="flex flex-wrap gap-2 pt-1">
          {AGENT_PROMPTS.map((item, idx) => {
            const selected = tab === 'agent' && promptIdx === idx;
            return (
              <button
                key={item.label}
                type="button"
                onClick={() => {
                  setPromptIdx(idx);
                  setTab('agent');
                }}
                aria-pressed={selected}
                className="rounded-[var(--x-radius)] border px-3 py-1.5 text-left text-sm font-medium transition-colors"
                style={{
                  borderColor: selected ? 'var(--x-fg)' : 'var(--x-line-strong)',
                  backgroundColor: selected ? 'var(--x-selected)' : 'var(--x-raised)',
                  color: 'var(--x-fg)',
                }}
              >
                {item.label}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-4 pt-1 font-mono text-sm" style={{ color: 'var(--x-fg-2)' }}>
          <a href="/setup.md" target="_blank" rel="noreferrer" className="underline underline-offset-4 hover:opacity-75">
            /setup.md
          </a>
          <a href="/SKILL.md" target="_blank" rel="noreferrer" className="underline underline-offset-4 hover:opacity-75">
            /SKILL.md
          </a>
          <a href="/api/v1/openapi.json" target="_blank" rel="noreferrer" className="underline underline-offset-4 hover:opacity-75">
            /openapi.json
          </a>
          <Link href="/docs/ai-agents" className="x-link font-sans font-medium text-fg">
            How agents use Toggle
          </Link>
        </div>
      </div>

      {/* Right: the code panel */}
      <div
        className="min-w-0 overflow-hidden rounded-[var(--x-radius-lg)] border shadow-[var(--x-shadow-pop)] lg:col-span-7"
        style={{
          backgroundColor: 'var(--x-code-bg)',
          borderColor: 'var(--x-code-line)',
        }}
      >
        <div
          className="flex items-center justify-between gap-2 border-b px-3 py-2 sm:px-4"
          style={{ borderColor: 'var(--x-code-line)' }}
        >
          <div className="flex min-w-0 items-center gap-1 overflow-x-auto" role="tablist" aria-label="Code example">
            {(
              [
                { id: 'ts', label: 'TypeScript' },
                { id: 'react', label: 'React' },
                { id: 'openfeature', label: 'OpenFeature' },
                { id: 'agent', label: 'Coding agent' },
              ] as const
            ).map((item) => {
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setTab(item.id)}
                  className={`shrink-0 rounded-[var(--x-radius-sm)] px-2.5 py-1 text-xs font-medium transition-colors ${
                    active ? 'bg-code-line text-code-fg' : 'text-code-muted hover:text-code-fg'
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => handleCopy(copyValue, tab === 'agent' ? 'Prompt' : 'Code')}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-[var(--x-radius-sm)] border border-code-line px-2.5 py-1 text-xs font-medium text-code-fg transition-colors hover:bg-code-line"
          >
            {copied ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
            <span>{copied ? 'Copied' : 'Copy'}</span>
          </button>
        </div>

        {tab === 'agent' ? (
          <div className="p-5">
            <div className="rounded-[var(--x-radius)] border border-code-line p-4 text-md leading-[1.6] text-code-fg select-all">
              {activePrompt.prompt}
            </div>
          </div>
        ) : (
          <div className="p-4">
            <div className="mb-2 font-mono text-2xs text-code-muted">{CODE_BY_TAB[tab].filename}</div>
            <pre className="overflow-x-auto font-mono text-sm leading-[1.65]">
              <code>
                {CODE_BY_TAB[tab].code.split('\n').map((line, i) => (
                  <div key={i} className="flex gap-3.5">
                    <span className="w-5 shrink-0 select-none text-right text-code-muted opacity-60 tabular">{i + 1}</span>
                    <span className="whitespace-pre">{highlightLine(line)}</span>
                  </div>
                ))}
              </code>
            </pre>
          </div>
        )}
      </div>
    </section>
  );
}
