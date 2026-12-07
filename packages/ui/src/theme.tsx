'use client';

import { useCallback, useEffect, useState } from 'react';

export type ThemeChoice = 'system' | 'light' | 'dark';
const KEY = 'x1991-theme';

export const themeScript = `(function(){try{var c=localStorage.getItem('${KEY}')||'system';var d=c==='dark'||(c==='system'&&matchMedia('(prefers-color-scheme: dark)').matches);document.documentElement.dataset.theme=d?'dark':'light';}catch(e){document.documentElement.dataset.theme='light';}})();`;

function apply(choice: ThemeChoice) {
  const dark = choice === 'dark' || (choice === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
}

export function useTheme(): { choice: ThemeChoice; setChoice: (choice: ThemeChoice) => void; cycle: () => void } {
  const [choice, setState] = useState<ThemeChoice>('system');
  useEffect(() => {
    const stored = (localStorage.getItem(KEY) as ThemeChoice | null) ?? 'system';
    setState(stored);
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => apply((localStorage.getItem(KEY) as ThemeChoice | null) ?? 'system');
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);
  const setChoice = useCallback((next: ThemeChoice) => {
    localStorage.setItem(KEY, next);
    setState(next);
    apply(next);
  }, []);
  const cycle = useCallback(() => {
    const order: ThemeChoice[] = ['system', 'light', 'dark'];
    const current = (localStorage.getItem(KEY) as ThemeChoice | null) ?? 'system';
    setChoice(order[(order.indexOf(current) + 1) % order.length]!);
  }, [setChoice]);
  return { choice, setChoice, cycle };
}
