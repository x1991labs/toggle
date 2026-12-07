'use client';

import { useId, useState, type ClipboardEvent, type KeyboardEvent, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { cn } from '@x1991/ui';

/**
 * A text field that turns what you type into chips. Enter or a comma adds a
 * chip, Backspace on an empty field removes the last one, and pasting a
 * comma-separated list adds them all. `validate` returns a reason to refuse a
 * value, which is shown under the field.
 */
export function ChipInput({
  id,
  values,
  onChange,
  validate,
  placeholder,
  disabled,
  mono,
  label,
  chipLabel,
  className,
  inputMode,
  hint,
}: {
  id?: string;
  values: string[];
  onChange: (next: string[]) => void;
  validate?: (raw: string) => string | null;
  placeholder?: string;
  disabled?: boolean;
  mono?: boolean;
  /** Accessible name for the text field. */
  label: string;
  chipLabel?: (value: string) => ReactNode;
  className?: string;
  inputMode?: 'text' | 'decimal' | 'email';
  hint?: string;
}) {
  const autoId = useId();
  const inputId = id ?? `chips-${autoId}`;
  const errorId = `${inputId}-error`;
  const hintId = `${inputId}-hint`;
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);

  const commit = (raw: string): boolean => {
    const parts = raw
      .split(/[,\n]/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length === 0) {
      setDraft('');
      return true;
    }
    const next = [...values];
    const rejected: string[] = [];
    let reason: string | null = null;
    for (const part of parts) {
      const problem = validate?.(part) ?? null;
      if (problem) {
        rejected.push(part);
        reason ??= problem;
        continue;
      }
      if (!next.includes(part)) next.push(part);
    }
    if (next.length !== values.length) onChange(next);
    setDraft(rejected.join(', '));
    setError(reason);
    return rejected.length === 0;
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' || e.key === ',') {
      if (draft.trim() === '' && e.key === 'Enter') return;
      e.preventDefault();
      commit(draft);
    } else if (e.key === 'Backspace' && draft === '' && values.length > 0) {
      e.preventDefault();
      onChange(values.slice(0, -1));
    }
  };

  const onPaste = (e: ClipboardEvent<HTMLInputElement>) => {
    const text = e.clipboardData.getData('text');
    if (/[,\n]/.test(text)) {
      e.preventDefault();
      commit(draft + text);
    }
  };

  const describedBy = [error ? errorId : null, hint ? hintId : null].filter(Boolean).join(' ') || undefined;

  return (
    <div className={cn('min-w-0', className)}>
      <div
        className={cn(
          'flex min-h-8 w-full flex-wrap items-center gap-1 rounded-[var(--x-radius)] border bg-raised px-1.5 py-[3px] text-sm transition-[border-color,box-shadow] duration-[var(--x-fast)]',
          error ? 'border-bad' : 'border-line-strong hover:border-fg-3',
          'focus-within:border-accent focus-within:shadow-[0_0_0_3px_var(--x-selected)]',
          disabled && 'cursor-not-allowed opacity-50 hover:border-line-strong',
        )}
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) {
            e.preventDefault();
            document.getElementById(inputId)?.focus();
          }
        }}
      >
        {values.map((v) => (
          <span
            key={v}
            className={cn(
              'inline-flex h-[22px] max-w-full items-center gap-0.5 rounded-[var(--x-radius-sm)] border border-line bg-surface pl-1.5 text-xs text-fg',
              mono && 'font-mono',
              disabled && 'pr-1.5',
            )}
          >
            <span className="truncate">{chipLabel ? chipLabel(v) : v}</span>
            {disabled ? null : (
              <button
                type="button"
                onClick={() => onChange(values.filter((x) => x !== v))}
                aria-label={`Remove ${v}`}
                className="inline-flex h-[20px] w-[20px] shrink-0 items-center justify-center rounded-[var(--x-radius-sm)] text-fg-3 hover:bg-hover hover:text-fg"
              >
                <X className="h-3 w-3" aria-hidden="true" />
              </button>
            )}
          </span>
        ))}
        <input
          id={inputId}
          aria-label={label}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          disabled={disabled}
          inputMode={inputMode}
          value={draft}
          placeholder={values.length === 0 ? placeholder : undefined}
          onChange={(e) => {
            setDraft(e.target.value);
            if (error) setError(null);
          }}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          onBlur={() => {
            if (draft.trim()) commit(draft);
          }}
          className={cn(
            'h-6 min-w-[6rem] flex-1 bg-transparent px-1 text-sm text-fg outline-none placeholder:text-fg-3 disabled:cursor-not-allowed',
            mono && 'font-mono text-xs',
          )}
        />
      </div>
      {error ? (
        <p id={errorId} className="mt-1 text-xs text-bad">
          {error}
        </p>
      ) : hint ? (
        <p id={hintId} className="mt-1 text-xs text-fg-3">
          {hint}
        </p>
      ) : null}
    </div>
  );
}
