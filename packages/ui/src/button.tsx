import type { ButtonHTMLAttributes, AnchorHTMLAttributes, ReactNode } from 'react';
import { cn } from './cn';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'lg';

const base =
  'inline-flex select-none items-center justify-center gap-1.5 whitespace-nowrap rounded-[var(--x-radius)] font-medium ' +
  'transition-[background-color,border-color,color,opacity] duration-[var(--x-fast)] ' +
  'disabled:pointer-events-none disabled:opacity-45 aria-disabled:pointer-events-none aria-disabled:opacity-45';

const variants: Record<ButtonVariant, string> = {
  primary: 'border border-accent bg-accent text-accent-fg shadow-[inset_0_-1px_0_rgb(0_0_0/0.18)] hover:bg-accent-hover hover:border-accent-hover active:translate-y-px',
  secondary: 'border border-line-strong bg-raised text-fg hover:bg-surface active:bg-active',
  ghost: 'text-fg-2 hover:bg-hover hover:text-fg active:bg-active',
  danger: 'border border-bad/40 bg-raised text-bad hover:bg-bad-soft active:bg-bad-soft',
};

const sizes: Record<ButtonSize, string> = {
  sm: 'h-7 px-2.5 text-xs',
  md: 'h-8 px-3 text-sm',
  lg: 'h-10 px-4 text-base',
};

export function buttonClass(variant: ButtonVariant = 'secondary', size: ButtonSize = 'md', className?: string) {
  return cn(base, variants[variant], sizes[size], className);
}

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  shortcut?: ReactNode;
}

export function Button({ variant, size, className, shortcut, children, type = 'button', ...rest }: ButtonProps) {
  return (
    <button type={type} className={buttonClass(variant, size, className)} {...rest}>
      {children}
      {shortcut ? <span className="ml-0.5 font-mono text-2xs opacity-60">{shortcut}</span> : null}
    </button>
  );
}

export interface LinkButtonProps extends AnchorHTMLAttributes<HTMLAnchorElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
}

export function LinkButton({ variant, size, className, children, ...rest }: LinkButtonProps) {
  return (
    <a className={buttonClass(variant, size, className)} {...rest}>
      {children}
    </a>
  );
}
