// src/components/input/mention-dropdown.tsx
import { useState, useEffect, useRef, useId, useCallback, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import cn from 'clsx';
import { VerifiedBadge } from '@components/ui/verified-badge';
import { HeroIcon } from '@components/ui/hero-icon';
import { detectActiveMentionQuery, type ActiveMentionMatch } from '@lib/mentions';
import { useI18n } from '@lib/i18n';
import type { RefObject, KeyboardEvent as ReactKeyboardEvent } from 'react';

export interface MentionCandidateUser {
  uid: string;
  account: string;
  nickname: string;
  avatarUrl?: string;
  photoURL?: string;
  grade?: string;
  className?: string;
  verified?: boolean;
  verifiedType?: 'blue' | 'gold' | 'grey' | null;
  isFollowing?: boolean;
  isMutual?: boolean;
}

interface UseMentionAutocompleteOptions {
  inputRef: RefObject<HTMLTextAreaElement | HTMLInputElement>;
  value: string;
  onChangeValue: (nextValue: string) => void;
  disabled?: boolean;
}

export interface MentionAutocompleteController {
  isOpen: boolean;
  query: string;
  candidates: MentionCandidateUser[];
  loading: boolean;
  activeIndex: number;
  setActiveIndex: (index: number) => void;
  listboxId: string;
  activeOptionId: string | undefined;
  inputRef: RefObject<HTMLTextAreaElement | HTMLInputElement>;
  syncCaret: (textValue?: string, explicitCaret?: number | null) => void;
  handleKeyDown: (e: ReactKeyboardEvent<HTMLTextAreaElement | HTMLInputElement>) => boolean;
  selectCandidate: (candidate: MentionCandidateUser) => void;
  triggerAtButton: () => void;
  closeDropdown: () => void;
  wasRecentlyDismissedByEscape: () => boolean;
}

export function useMentionAutocomplete({
  inputRef,
  value,
  onChangeValue,
  disabled = false
}: UseMentionAutocompleteOptions): MentionAutocompleteController {
  const listboxId = useId();
  const [match, setMatch] = useState<ActiveMentionMatch | null>(null);
  const [candidates, setCandidates] = useState<MentionCandidateUser[]>([]);
  const [loading, setLoading] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const lastEscapeDismissAtRef = useRef<number>(0);
  const valueRef = useRef(value);
  valueRef.current = value;

  const isOpen = Boolean(!disabled && match !== null);
  const query = match?.query ?? '';

  const closeDropdown = useCallback(() => {
    setMatch(null);
    setActiveIndex(0);
  }, []);

  const syncCaret = useCallback(
    (textValue?: string, explicitCaret?: number | null) => {
      if (disabled) {
        setMatch(null);
        return;
      }
      const currentText = textValue !== undefined ? textValue : valueRef.current;
      const el = inputRef.current;
      const caret =
        typeof explicitCaret === 'number'
          ? explicitCaret
          : el && typeof el.selectionStart === 'number'
          ? el.selectionStart
          : currentText.length;

      const detected = detectActiveMentionQuery(currentText, caret);
      setMatch(detected);
      if (!detected) {
        setActiveIndex(0);
      }
    },
    [disabled, inputRef]
  );

  // 当 value 被外部清空（如发送成功或丢弃草稿）时自动收起弹窗
  useEffect(() => {
    if (!value) {
      setMatch(null);
      setActiveIndex(0);
    }
  }, [value]);

  // 根据当前 @ 后的关键词防抖拉取推荐/搜索同学列表
  useEffect(() => {
    if (!isOpen || match === null) {
      return;
    }

    let cancelled = false;
    const q = match.query.trim();
    setLoading(true);

    const delay = q.length === 0 ? 0 : 120;
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(
          `/api/users?q=${encodeURIComponent(q)}&limit=8&mention=1`,
          { credentials: 'include' }
        );
        const data = await res.json();
        if (!cancelled && res.ok && data?.success && Array.isArray(data.users)) {
          setCandidates(data.users);
          setActiveIndex(0);
        }
      } catch {
        if (!cancelled) {
          setCandidates([]);
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }, delay);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [isOpen, match?.query]);

  const selectCandidate = useCallback(
    (candidate: MentionCandidateUser) => {
      if (!candidate?.account) return;
      const el = inputRef.current;
      const currentText = valueRef.current;
      const currentCaret =
        el && typeof el.selectionStart === 'number' ? el.selectionStart : currentText.length;
      const activeMatch =
        match || detectActiveMentionQuery(currentText, currentCaret) || {
          query: '',
          startIndex: currentCaret,
          endIndex: currentCaret
        };

      const prefix = currentText.slice(0, activeMatch.startIndex);
      const suffix = currentText.slice(activeMatch.endIndex);
      const needsTrailingSpace = suffix.length === 0 || !/^\s/.test(suffix);
      const inserted = `@${candidate.account}${needsTrailingSpace ? ' ' : ''}`;
      const nextText = `${prefix}${inserted}${suffix}`;
      const nextCaret = prefix.length + inserted.length;

      onChangeValue(nextText);
      setMatch(null);
      setActiveIndex(0);

      requestAnimationFrame(() => {
        const target = inputRef.current;
        if (target) {
          target.focus();
          try {
            target.setSelectionRange(nextCaret, nextCaret);
          } catch {
            // ignore
          }
        }
      });
    },
    [inputRef, match, onChangeValue]
  );

  const triggerAtButton = useCallback(() => {
    if (disabled) return;
    const el = inputRef.current;
    const currentText = valueRef.current;
    const start =
      el && typeof el.selectionStart === 'number' ? el.selectionStart : currentText.length;
    const end =
      el && typeof el.selectionEnd === 'number' ? el.selectionEnd : start;

    // 若光标前本身已经在有效的 @ 查询中，直接聚焦并展开候选列表
    const existing = detectActiveMentionQuery(currentText, start);
    if (existing) {
      setMatch(existing);
      requestAnimationFrame(() => {
        el?.focus();
      });
      return;
    }

    const before = currentText.slice(0, start);
    const after = currentText.slice(end);
    // 若前一字符为英文字母/数字（避免拼成类似邮箱字符导致不触发），自动补一个空格
    const needsLeadingSpace =
      before.length > 0 && /[A-Za-z0-9._%+-]$/.test(before);
    const insertToken = `${needsLeadingSpace ? ' ' : ''}@`;
    const nextText = `${before}${insertToken}${after}`;
    const nextCaret = before.length + insertToken.length;

    onChangeValue(nextText);
    setMatch({
      query: '',
      startIndex: nextCaret - 1,
      endIndex: nextCaret
    });
    setActiveIndex(0);

    requestAnimationFrame(() => {
      const target = inputRef.current;
      if (target) {
        target.focus();
        try {
          target.setSelectionRange(nextCaret, nextCaret);
        } catch {
          // ignore
        }
      }
    });
  }, [disabled, inputRef, onChangeValue]);

  const handleKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLTextAreaElement | HTMLInputElement>): boolean => {
      if (!isOpen) return false;

      // IME 输入法安全保护：正在拼音/候选词组合时不拦截按键，避免误确认提及项
      const isComposing =
        Boolean(e.nativeEvent?.isComposing) || e.keyCode === 229;

      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        lastEscapeDismissAtRef.current = Date.now();
        closeDropdown();
        return true;
      }

      if (isComposing) {
        return false;
      }

      if (e.key === 'ArrowDown' && candidates.length > 0) {
        e.preventDefault();
        setActiveIndex((prev) => (prev + 1) % candidates.length);
        return true;
      }

      if (e.key === 'ArrowUp' && candidates.length > 0) {
        e.preventDefault();
        setActiveIndex((prev) => (prev - 1 + candidates.length) % candidates.length);
        return true;
      }

      if (
        (e.key === 'Enter' || e.key === 'Tab') &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.shiftKey &&
        candidates.length > 0
      ) {
        const chosen = candidates[activeIndex] || candidates[0];
        if (chosen) {
          e.preventDefault();
          e.stopPropagation();
          selectCandidate(chosen);
          return true;
        }
      }

      return false;
    },
    [activeIndex, candidates, closeDropdown, isOpen, selectCandidate]
  );

  const wasRecentlyDismissedByEscape = useCallback((): boolean => {
    return Date.now() - lastEscapeDismissAtRef.current < 220;
  }, []);

  const activeOptionId =
    isOpen && candidates[activeIndex] ? `${listboxId}-opt-${activeIndex}` : undefined;

  return {
    isOpen,
    query,
    candidates,
    loading,
    activeIndex,
    setActiveIndex,
    listboxId,
    activeOptionId,
    inputRef,
    syncCaret,
    handleKeyDown,
    selectCandidate,
    triggerAtButton,
    closeDropdown,
    wasRecentlyDismissedByEscape
  };
}

type MentionDropdownProps = {
  controller: MentionAutocompleteController;
  /**
   * 在弹窗（Modal）内部设为 true，采用流式内嵌布局，防止被 Dialog 的 overflow-hidden 裁切
   */
  inline?: boolean;
  className?: string;
};

function computeMentionFloatingLayout(
  anchorEl: HTMLElement | null
): { containerStyle: CSSProperties; listMaxHeight: number } {
  if (typeof window === 'undefined' || !anchorEl) {
    return {
      containerStyle: { position: 'fixed', top: 120, left: 16, width: 300, zIndex: 9995 },
      listMaxHeight: 220
    };
  }
  const rect = anchorEl.getBoundingClientRect();
  const vw = window.innerWidth || 375;
  const vh = window.innerHeight || 667;
  const vv = window.visualViewport;
  const visibleTop = vv ? vv.offsetTop : 0;
  const visibleBottom = vv ? vv.offsetTop + vv.height : vh;

  const desiredWidth = Math.min(Math.max(rect.width, 296), 360, vw - 16);
  const left = Math.max(8, Math.min(rect.left, vw - desiredWidth - 8));

  const margin = 10;
  const gap = 6;
  const spaceBelow = visibleBottom - rect.bottom - margin;
  const spaceAbove = rect.top - visibleTop - margin;
  const placeAbove = spaceBelow < 210 && spaceAbove > spaceBelow;

  if (placeAbove) {
    const avail = Math.max(150, Math.min(280, spaceAbove - gap));
    return {
      containerStyle: {
        position: 'fixed',
        left,
        width: desiredWidth,
        top: 'auto',
        bottom: Math.max(margin, vh - rect.top + gap),
        zIndex: 9995
      },
      listMaxHeight: Math.max(116, avail - 36)
    };
  }

  const avail = Math.max(150, Math.min(280, spaceBelow - gap));
  return {
    containerStyle: {
      position: 'fixed',
      left,
      width: desiredWidth,
      top: Math.max(margin, rect.bottom + gap),
      bottom: 'auto',
      zIndex: 9995
    },
    listMaxHeight: Math.max(116, avail - 36)
  };
}

export function MentionDropdown({
  controller,
  inline = false,
  className
}: MentionDropdownProps): JSX.Element | null {
  const { locale } = useI18n();
  const isZh = locale === 'zh';
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [, setLayoutTick] = useState(0);

  const {
    isOpen,
    query,
    candidates,
    loading,
    activeIndex,
    setActiveIndex,
    listboxId,
    inputRef,
    selectCandidate,
    closeDropdown
  } = controller;

  useEffect(() => {
    if (!isOpen) return;
    const handleOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (inputRef.current && inputRef.current.contains(target)) {
        return;
      }
      if (containerRef.current && !containerRef.current.contains(target)) {
        const tag = (target as HTMLElement)?.tagName;
        if (tag !== 'TEXTAREA' && tag !== 'INPUT') {
          closeDropdown();
        }
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [isOpen, inputRef, closeDropdown]);

  useEffect(() => {
    if (!isOpen || inline || typeof window === 'undefined') return;
    let rafId = 0;
    const sync = () => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        setLayoutTick((t) => (t + 1) % 100000);
      });
    };
    sync();
    window.addEventListener('scroll', sync, { capture: true, passive: true });
    window.addEventListener('resize', sync, { passive: true });
    const vv = window.visualViewport;
    vv?.addEventListener('resize', sync);
    vv?.addEventListener('scroll', sync);
    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('scroll', sync, true);
      window.removeEventListener('resize', sync);
      vv?.removeEventListener('resize', sync);
      vv?.removeEventListener('scroll', sync);
    };
  }, [isOpen, inline]);

  if (!isOpen) return null;

  const floating = !inline
    ? computeMentionFloatingLayout(inputRef.current)
    : null;

  const dropdownNode = (
    <div
      ref={containerRef}
      style={floating ? floating.containerStyle : undefined}
      onClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => {
        // 阻止输入框失焦，确保光标选区稳定插入 @账号
        e.preventDefault();
      }}
      className={cn(
        'overflow-hidden rounded-2xl border border-light-border dark:border-dark-border bg-white dark:bg-[#0F1419] shadow-[0_12px_36px_rgba(15,20,25,0.22)] dark:shadow-[0_12px_36px_rgba(0,0,0,0.75)]',
        inline ? 'mt-2 w-full' : 'fixed z-[9995]',
        className
      )}
    >
      <div className='flex items-center justify-between border-b border-light-border/70 bg-[#F7F9F9] dark:bg-[#16181C] px-3 py-1.5 text-[11px] dark:border-dark-border/70'>
        <span className='flex items-center gap-1 font-bold text-light-secondary dark:text-dark-secondary'>
          <HeroIcon iconName='AtSymbolIcon' className='h-3.5 w-3.5 text-main-accent' />
          {query
            ? isZh
              ? `搜索 “@${query}”`
              : `Matching "@${query}"`
            : isZh
            ? '选择要 @提及 的同学'
            : 'Mention a classmate'}
        </span>
        <button
          type='button'
          onClick={() => closeDropdown()}
          className='rounded-full p-0.5 text-light-secondary hover:bg-light-primary/10 hover:text-light-primary dark:text-dark-secondary dark:hover:bg-dark-primary/10 dark:hover:text-dark-primary'
          aria-label={isZh ? '关闭提及候选列表' : 'Close mention suggestions'}
        >
          <HeroIcon iconName='XMarkIcon' className='h-3.5 w-3.5' />
        </button>
      </div>

      <div
        id={listboxId}
        role='listbox'
        aria-label={isZh ? '提及用户候选列表' : 'Mention user suggestions'}
        style={floating ? { maxHeight: floating.listMaxHeight } : undefined}
        className={cn(
          'overflow-y-auto overscroll-contain divide-y divide-light-border/40 dark:divide-dark-border/40',
          inline && 'max-h-60'
        )}
      >
        {loading && candidates.length === 0 ? (
          <div className='px-3 py-4 text-center text-xs text-light-secondary dark:text-dark-secondary'>
            {isZh ? '正在查找同学...' : 'Searching users...'}
          </div>
        ) : candidates.length === 0 ? (
          <div className='px-3 py-4 text-center text-xs text-light-secondary dark:text-dark-secondary'>
            {isZh ? `未找到匹配 “@${query}” 的同学` : `No users matching "@${query}"`}
          </div>
        ) : (
          candidates.map((u, idx) => {
            const active = idx === activeIndex;
            const avatarSrc = u.avatarUrl || u.photoURL || '/assets/avatars/default.png';
            return (
              <button
                key={u.uid}
                id={`${listboxId}-opt-${idx}`}
                role='option'
                aria-selected={active}
                type='button'
                onMouseEnter={() => setActiveIndex(idx)}
                onClick={() => selectCandidate(u)}
                className={cn(
                  'flex min-h-[46px] w-full items-center justify-between gap-2.5 px-3 py-2 text-left transition-colors',
                  active
                    ? 'bg-main-accent/10'
                    : 'hover:bg-light-primary/5 dark:hover:bg-dark-primary/10'
                )}
              >
                <div className='flex min-w-0 items-center gap-2.5'>
                  <img
                    src={avatarSrc}
                    alt={u.nickname}
                    className='h-8 w-8 shrink-0 rounded-full object-cover bg-main-sidebar-background'
                  />
                  <div className='min-w-0'>
                    <div className='flex items-center gap-1'>
                      <span className='truncate text-xs font-bold text-light-primary dark:text-dark-primary'>
                        {u.nickname}
                      </span>
                      <VerifiedBadge
                        verified={Boolean(u.verified)}
                        verifiedType={u.verifiedType || null}
                        className='h-3.5 w-3.5 shrink-0'
                      />
                    </div>
                    <div className='truncate text-[11px] text-light-secondary dark:text-dark-secondary'>
                      @{u.account}
                      {u.grade ? ` · ${u.grade}` : ''}
                      {u.className ? ` · ${u.className}` : ''}
                    </div>
                  </div>
                </div>

                {u.isMutual ? (
                  <span className='shrink-0 rounded-full bg-emerald-500/10 px-2 py-0.5 text-[10px] font-bold text-emerald-600 dark:text-emerald-400'>
                    {isZh ? '互相关注' : 'Mutual'}
                  </span>
                ) : u.isFollowing ? (
                  <span className='shrink-0 rounded-full bg-main-accent/10 px-2 py-0.5 text-[10px] font-bold text-main-accent'>
                    {isZh ? '已关注' : 'Following'}
                  </span>
                ) : null}
              </button>
            );
          })
        )}
      </div>
    </div>
  );

  if (!inline && typeof document !== 'undefined') {
    return createPortal(dropdownNode, document.body);
  }
  return dropdownNode;
}
