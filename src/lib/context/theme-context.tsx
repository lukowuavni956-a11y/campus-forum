/* eslint-disable react-hooks/exhaustive-deps */

import { useState, useEffect, createContext, useContext, useCallback } from 'react';
import type { ReactNode, ChangeEvent } from 'react';
import type { Theme, ResolvedTheme, Accent } from '@lib/types/theme';

export interface ThemeContextType {
  theme: Theme;
  resolvedTheme: ResolvedTheme;
  accent: Accent;
  setTheme: (theme: Theme) => void;
  toggleTheme: () => void;
  changeTheme: ({ target: { value } }: ChangeEvent<HTMLInputElement>) => void;
  changeAccent: ({ target: { value } }: ChangeEvent<HTMLInputElement>) => void;
}

export const ThemeContext = createContext<ThemeContextType | null>(null);

type ThemeContextProviderProps = {
  children: ReactNode;
};

const THEME_STORAGE_KEY = 'x-campus-theme';
const ACCENT_STORAGE_KEY = 'accent';

function getSystemPrefersDark(): boolean {
  if (typeof window === 'undefined') return true;
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

function resolveTheme(currentTheme: Theme): ResolvedTheme {
  if (currentTheme === 'system') {
    return getSystemPrefersDark() ? 'dark' : 'light';
  }
  return currentTheme === 'dark' ? 'dark' : 'light';
}

function setInitialTheme(): Theme {
  if (typeof window === 'undefined') return 'dark';
  const saved = localStorage.getItem(THEME_STORAGE_KEY) || localStorage.getItem('theme');
  if (saved === 'light' || saved === 'dark' || saved === 'system') {
    return saved as Theme;
  }
  return 'system';
}

function setInitialAccent(): Accent {
  if (typeof window === 'undefined') return 'blue';
  const saved = localStorage.getItem(ACCENT_STORAGE_KEY) as Accent | null;
  return saved ?? 'blue';
}

export function ThemeContextProvider({ children }: ThemeContextProviderProps): JSX.Element {
  const [theme, setThemeState] = useState<Theme>(setInitialTheme);
  const [accent, setAccentState] = useState<Accent>(setInitialAccent);
  const [resolvedTheme, setResolvedTheme] = useState<ResolvedTheme>(() => resolveTheme(theme));

  const applyDomTheme = useCallback((targetResolved: ResolvedTheme) => {
    if (typeof document === 'undefined') return;
    const root = document.documentElement;
    if (targetResolved === 'dark') {
      root.classList.add('dark');
      root.style.colorScheme = 'dark';
    } else {
      root.classList.remove('dark');
      root.style.colorScheme = 'light';
    }
  }, []);

  const setTheme = useCallback((newTheme: Theme) => {
    setThemeState(newTheme);
    if (typeof window !== 'undefined') {
      localStorage.setItem(THEME_STORAGE_KEY, newTheme);
      localStorage.setItem('theme', newTheme);
    }
    const resolved = resolveTheme(newTheme);
    setResolvedTheme(resolved);
    applyDomTheme(resolved);
  }, [applyDomTheme]);

  const toggleTheme = useCallback(() => {
    const nextTheme: Theme = resolvedTheme === 'dark' ? 'light' : 'dark';
    setTheme(nextTheme);
  }, [resolvedTheme, setTheme]);

  // 监听系统深色/浅色偏好变更
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    const handleSystemChange = () => {
      if (theme === 'system') {
        const resolved = getSystemPrefersDark() ? 'dark' : 'light';
        setResolvedTheme(resolved);
        applyDomTheme(resolved);
      }
    };

    if (mediaQuery.addEventListener) {
      mediaQuery.addEventListener('change', handleSystemChange);
      return () => mediaQuery.removeEventListener('change', handleSystemChange);
    } else {
      mediaQuery.addListener(handleSystemChange);
      return () => mediaQuery.removeListener(handleSystemChange);
    }
  }, [theme, applyDomTheme]);

  // 组件挂载时校验与同步
  useEffect(() => {
    const currentResolved = resolveTheme(theme);
    setResolvedTheme(currentResolved);
    applyDomTheme(currentResolved);
  }, [theme, applyDomTheme]);

  // 切换强调色
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const root = document.documentElement;
    root.style.setProperty('--main-accent', `var(--accent-${accent})`);
    if (typeof window !== 'undefined') {
      localStorage.setItem(ACCENT_STORAGE_KEY, accent);
    }
  }, [accent]);

  const changeTheme = ({ target: { value } }: ChangeEvent<HTMLInputElement>): void => {
    setTheme(value as Theme);
  };

  const changeAccent = ({ target: { value } }: ChangeEvent<HTMLInputElement>): void => {
    setAccentState(value as Accent);
  };

  const value: ThemeContextType = {
    theme,
    resolvedTheme,
    accent,
    setTheme,
    toggleTheme,
    changeTheme,
    changeAccent
  };

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextType {
  const context = useContext(ThemeContext);
  if (!context) {
    throw new Error('useTheme must be used within an ThemeContextProvider');
  }
  return context;
}
