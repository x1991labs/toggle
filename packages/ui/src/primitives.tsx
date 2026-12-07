'use client';

import type { HTMLAttributes, InputHTMLAttributes, ReactNode, Ref, SelectHTMLAttributes, TextareaHTMLAttributes } from 'react';
import { cn } from './cn';

export function Kbd({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <kbd
      className={cn(
        'inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-[var(--x-radius-sm)] border border-line bg-surface px-1 font-mono text-2xs leading-none text-fg-2',
        className,
      )}
    >
      {children}
    </kbd>
  );
}

export type Tone = 'neutral' | 'ok' | 'bad' | 'warn';

const toneText: Record<Tone, string> = { neutral: 'text-fg-2', ok: 'text-ok', bad: 'text-bad', warn: 'text-warn' };
const toneSoft: Record<Tone, string> = { neutral: 'bg-hover', ok: 'bg-ok-soft', bad: 'bg-bad-soft', warn: 'bg-warn-soft' };

export function Badge({
  tone = 'neutral',
  outline,
  className,
  children,
  ...rest
}: HTMLAttributes<HTMLSpanElement> & { tone?: Tone; outline?: boolean }) {
  return (
    <span
      className={cn(
        'inline-flex h-[18px] items-center gap-1 whitespace-nowrap rounded-[var(--x-radius-sm)] px-1.5 text-2xs font-medium leading-none',
        outline ? 'border border-line text-fg-2' : cn(toneSoft[tone], toneText[tone]),
        className,
      )}
      {...rest}
    >
      {children}
    </span>
  );
}

export function StatusDot({
  tone = 'neutral',
  shape = 'filled',
  className,
  label,
}: {
  tone?: Tone;
  shape?: 'filled' | 'ring' | 'dash';
  className?: string;
  label?: string;
}) {
  const color = { neutral: 'var(--x-fg-3)', ok: 'var(--x-ok)', bad: 'var(--x-bad)', warn: 'var(--x-warn)' }[tone];
  return (
    <span
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={cn('inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center', className)}
    >
      {shape === 'dash' ? (
        <span className="h-[1.5px] w-2 rounded-full" style={{ background: color }} />
      ) : (
        <span
          className="h-[7px] w-[7px] rounded-full"
          style={shape === 'ring' ? { boxShadow: `inset 0 0 0 1.5px ${color}` } : { background: color }}
        />
      )}
    </span>
  );
}

/** Accessible binary switch for toggling flags and boolean controls. */
export function Switch({
  checked,
  onCheckedChange,
  disabled,
  label,
  className,
  size = 'md',
}: {
  checked: boolean;
  onCheckedChange: (next: boolean) => void;
  disabled?: boolean;
  label?: string;
  className?: string;
  size?: 'md' | 'lg';
}) {
  const lg = size === 'lg';
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onCheckedChange(!checked)}
      className={cn(
        'relative inline-flex shrink-0 items-center rounded-full border shadow-[inset_0_1px_2px_rgb(0_0_0/0.14)] transition-colors duration-[var(--x-base)]',
        // Pixel sizes on purpose: the knob travel below is in pixels, and the
        // rem-based scale follows the 13px root size, which made the knob overshoot.
        lg ? 'h-[28px] w-[48px]' : 'h-[20px] w-[36px]',
        checked ? 'border-fg bg-fg' : 'border-line-strong bg-sunken',
        disabled ? 'cursor-not-allowed opacity-45' : 'cursor-pointer',
        className,
      )}
    >
      <span
        className={cn(
          'inline-block rounded-full shadow-[0_1px_2px_rgb(0_0_0/0.28)] transition-transform duration-[var(--x-base)] ease-[var(--x-ease)]',
          lg ? 'h-[20px] w-[20px]' : 'h-[14px] w-[14px]',
          checked ? cn('bg-accent', lg ? 'translate-x-[23px]' : 'translate-x-[18px]') : cn('bg-fg-2', lg ? 'translate-x-[3px]' : 'translate-x-[2px]'),
        )}
      />
    </button>
  );
}

const control =
  'w-full rounded-[var(--x-radius)] border border-line-strong bg-raised px-2.5 text-sm text-fg placeholder:text-fg-3 ' +
  'transition-[border-color,box-shadow] duration-[var(--x-fast)] hover:border-fg-3 focus:border-accent focus:shadow-[0_0_0_3px_var(--x-selected)] focus:outline-none ' +
  'disabled:cursor-not-allowed disabled:opacity-50 aria-[invalid=true]:border-bad';

export function Input({ className, ref, ...rest }: InputHTMLAttributes<HTMLInputElement> & { ref?: Ref<HTMLInputElement> }) {
  return <input ref={ref} className={cn(control, 'h-8', className)} {...rest} />;
}

export function Textarea({ className, ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea className={cn(control, 'min-h-20 py-1.5 leading-relaxed', className)} {...rest} />;
}

export function Select({ className, style, children, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      className={cn(control, 'x-select h-8 min-w-0 truncate whitespace-nowrap', className)}
      style={style}
      {...rest}
    >
      {children}
    </select>
  );
}

export function Field({
  label,
  hint,
  error,
  htmlFor,
  children,
  className,
}: {
  label: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  htmlFor?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      <label htmlFor={htmlFor} className="text-xs font-medium text-fg">
        {label}
      </label>
      {children}
      {error ? <p className="text-xs text-bad">{error}</p> : hint ? <p className="text-xs leading-relaxed text-fg-3">{hint}</p> : null}
    </div>
  );
}

export function Segmented<T extends string>({
  value,
  onChange,
  options,
  size = 'md',
  label,
  className,
}: {
  value: T;
  onChange: (value: T) => void;
  options: Array<{ value: T; label: ReactNode; title?: string; disabled?: boolean }>;
  size?: 'sm' | 'md';
  label: string;
  className?: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className={cn('inline-flex rounded-[var(--x-radius)] border border-line bg-surface p-[2px]', className)}>
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={active}
            title={option.title}
            disabled={option.disabled}
            onClick={() => onChange(option.value)}
            className={cn(
              'rounded-[var(--x-radius-sm)] px-2 font-medium transition-colors duration-[var(--x-fast)] disabled:opacity-40',
              size === 'sm' ? 'h-[22px] text-2xs' : 'h-6 text-xs',
              active ? 'bg-raised text-fg shadow-[0_0_0_1px_var(--x-line-strong)]' : 'text-fg-2 hover:text-fg',
            )}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

export function Card({
  className,
  children,
  ...rest
}: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn('rounded-[var(--x-radius-lg)] border border-line bg-raised shadow-[var(--x-shadow-sheet)]', className)}
      {...rest}
    >
      {children}
    </div>
  );
}

export function Tabs<T extends string>({
  value,
  onChange,
  items,
  className,
}: {
  value: T;
  onChange: (value: T) => void;
  items: Array<{ value: T; label: ReactNode; count?: number }>;
  className?: string;
}) {
  return (
    <div role="tablist" className={cn('flex items-center gap-1 border-b border-line', className)}>
      {items.map((item) => {
        const active = item.value === value;
        return (
          <button
            key={item.value}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(item.value)}
            className={cn(
              'relative -mb-px flex h-9 items-center gap-1.5 border-b-2 px-3 text-sm font-medium transition-colors',
              active ? 'border-fg text-fg' : 'border-transparent text-fg-2 hover:text-fg',
            )}
          >
            {item.label}
            {item.count !== undefined ? (
              <span className="rounded-[var(--x-radius-sm)] bg-surface px-1.5 py-0.5 font-mono text-2xs text-fg-3">{item.count}</span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}

export function EmptyState({
  title,
  children,
  action,
  className,
}: {
  title: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('flex w-full flex-col items-start gap-1.5 rounded-[var(--x-radius-lg)] border border-dashed border-line-strong px-5 py-8', className)}>
      <h3 className="text-base font-medium text-fg">{title}</h3>
      {children ? <div className="max-w-md text-sm leading-relaxed text-fg-2">{children}</div> : null}
      {action ? <div className="mt-2 flex items-center gap-2">{action}</div> : null}
    </div>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden className={cn('animate-pulse rounded-[var(--x-radius-sm)] bg-hover', className)} />;
}

export function SectionTitle({
  children,
  aside,
  className,
}: {
  children: ReactNode;
  aside?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('flex items-baseline justify-between gap-4 border-b border-line pb-2', className)}>
      <h2 className="text-sm font-medium text-fg">{children}</h2>
      {aside ? <div className="text-xs text-fg-3">{aside}</div> : null}
    </div>
  );
}

export function CodeBlock({
  code,
  label,
  className,
}: {
  code: string;
  label?: string;
  className?: string;
}) {
  return (
    <div className={cn('overflow-hidden rounded-[var(--x-radius-lg)] border border-code-line bg-code-bg', className)}>
      {label ? (
        <div className="flex items-center justify-between border-b border-code-line px-3.5 py-2 text-2xs font-medium text-code-muted">
          <span>{label}</span>
        </div>
      ) : null}
      <pre className="overflow-x-auto p-3.5 font-mono text-xs leading-relaxed text-code-fg">
        <code>{code}</code>
      </pre>
    </div>
  );
}
