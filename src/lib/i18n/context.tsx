// src/lib/i18n/context.tsx
import { createContext, useContext, useState, useEffect, useCallback, useMemo } from 'react';
import type { ReactNode } from 'react';
import type { Locale, I18nDictionary } from './types';
import { en } from './locales/en';
import { zh } from './locales/zh';

export interface I18nContextType {
  locale: Locale;
  setLocale: (locale: Locale) => void;
  toggleLocale: () => void;
  isZh: boolean;
  t: (keyPath: string) => string;
  dictionary: I18nDictionary;
}

export const I18nContext = createContext<I18nContextType | null>(null);

const LOCALE_STORAGE_KEY = 'jw_locale_v2';

const dictionaries: Record<Locale, I18nDictionary> = {
  en,
  zh
};

function getInitialLocale(): Locale {
  if (typeof window === 'undefined') return 'zh';
  try {
    const saved = localStorage.getItem(LOCALE_STORAGE_KEY);
    if (saved === 'en' || saved === 'zh') return saved;
  } catch {}
  return 'zh'; // 默认语言设为简体中文
}

export function I18nProvider({ children }: { children: ReactNode }): JSX.Element {
  const [locale, setLocaleState] = useState<Locale>('zh');

  const setLocale = useCallback((newLocale: Locale) => {
    setLocaleState(newLocale);
    try {
      localStorage.setItem(LOCALE_STORAGE_KEY, newLocale);
      document.documentElement.lang = newLocale;
    } catch {}
  }, []);

  const toggleLocale = useCallback(() => {
    setLocale(locale === 'en' ? 'zh' : 'en');
  }, [locale, setLocale]);

  useEffect(() => {
    try {
      const saved = localStorage.getItem(LOCALE_STORAGE_KEY);
      if (saved === 'en' || saved === 'zh') {
        setLocaleState(saved);
        document.documentElement.lang = saved;
      } else {
        setLocaleState('zh');
        document.documentElement.lang = 'zh';
      }
    } catch {}
  }, []);

  const currentDict = dictionaries[locale] || dictionaries.zh;

  const t = useCallback(
    (keyPath: string): string => {
      const parts = keyPath.split('.');
      let current: any = currentDict;
      for (const part of parts) {
        if (current && typeof current === 'object' && part in current) {
          current = current[part];
        } else {
          // 回退查找中文
          let fallback: any = dictionaries.zh;
          for (const fbPart of parts) {
            if (fallback && typeof fallback === 'object' && fbPart in fallback) {
              fallback = fallback[fbPart];
            } else {
              fallback = undefined;
              break;
            }
          }
          return typeof fallback === 'string' ? fallback : keyPath;
        }
      }
      return typeof current === 'string' ? current : keyPath;
    },
    [currentDict]
  );

  const value = useMemo(
    () => ({
      locale,
      setLocale,
      toggleLocale,
      isZh: locale === 'zh',
      t,
      dictionary: currentDict
    }),
    [locale, setLocale, toggleLocale, t, currentDict]
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextType {
  const context = useContext(I18nContext);
  if (!context) {
    // 允许安全回退避免在 SSR 或非 Provider 异常崩溃
    return {
      locale: 'zh',
      setLocale: () => {},
      toggleLocale: () => {},
      isZh: true,
      t: (key: string) => {
        const parts = key.split('.');
        let current: any = zh;
        for (const p of parts) {
          if (current && typeof current === 'object' && p in current) {
            current = current[p];
          } else {
            return key;
          }
        }
        return typeof current === 'string' ? current : key;
      },
      dictionary: zh
    };
  }
  return context;
}
