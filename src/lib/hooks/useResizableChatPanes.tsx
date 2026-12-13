// src/lib/hooks/useResizableChatPanes.tsx
import { useState, useEffect, useCallback, useRef } from 'react';

export interface ChatPaneWidths {
  sidebarWidth: number;
  listWidth: number;
  chatWidth: number;
}

export const DEFAULT_CHAT_PANE_WIDTHS: ChatPaneWidths = {
  sidebarWidth: 295,
  listWidth: 350,
  chatWidth: 640
};

const PANE_LIMITS: Record<keyof ChatPaneWidths, { min: number; max: number }> = {
  sidebarWidth: { min: 80, max: 360 },
  listWidth: { min: 240, max: 580 },
  chatWidth: { min: 380, max: 1320 }
};

const STORAGE_KEY = 'xcampus_chat_panes_v1';
const CHANGE_EVENT = 'xcampus:chat-pane-widths';

let cachedWidths: ChatPaneWidths | null = null;

function clampPaneWidth(key: keyof ChatPaneWidths, val: number): number {
  const { min, max } = PANE_LIMITS[key];
  return Math.round(Math.max(min, Math.min(max, val)));
}

function readStoredWidths(): ChatPaneWidths {
  if (cachedWidths) return cachedWidths;
  if (typeof window === 'undefined') return DEFAULT_CHAT_PANE_WIDTHS;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      cachedWidths = {
        sidebarWidth: clampPaneWidth(
          'sidebarWidth',
          Number(parsed.sidebarWidth) || DEFAULT_CHAT_PANE_WIDTHS.sidebarWidth
        ),
        listWidth: clampPaneWidth(
          'listWidth',
          Number(parsed.listWidth) || DEFAULT_CHAT_PANE_WIDTHS.listWidth
        ),
        chatWidth: clampPaneWidth(
          'chatWidth',
          Number(parsed.chatWidth) || DEFAULT_CHAT_PANE_WIDTHS.chatWidth
        )
      };
      return cachedWidths;
    }
  } catch {}
  cachedWidths = { ...DEFAULT_CHAT_PANE_WIDTHS };
  return cachedWidths;
}

function writeStoredWidths(next: ChatPaneWidths): void {
  cachedWidths = next;
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {}
  window.dispatchEvent(new CustomEvent(CHANGE_EVENT, { detail: next }));
}

export function useResizableChatPanes() {
  const [widths, setWidths] = useState<ChatPaneWidths>(DEFAULT_CHAT_PANE_WIDTHS);

  useEffect(() => {
    setWidths(readStoredWidths());
    const onSync = (e: Event) => {
      const detail = (e as CustomEvent<ChatPaneWidths>).detail;
      if (detail) {
        setWidths(detail);
      }
    };
    window.addEventListener(CHANGE_EVENT, onSync);
    return () => window.removeEventListener(CHANGE_EVENT, onSync);
  }, []);

  const updatePaneWidth = useCallback((key: keyof ChatPaneWidths, value: number) => {
    const current = readStoredWidths();
    const clamped = clampPaneWidth(key, value);
    if (current[key] === clamped) return;
    writeStoredWidths({
      ...current,
      [key]: clamped
    });
  }, []);

  const resetPaneWidth = useCallback((key: keyof ChatPaneWidths) => {
    const current = readStoredWidths();
    writeStoredWidths({
      ...current,
      [key]: DEFAULT_CHAT_PANE_WIDTHS[key]
    });
  }, []);

  return {
    widths,
    updatePaneWidth,
    resetPaneWidth
  };
}

interface PaneResizeHandleProps {
  paneKey: keyof ChatPaneWidths;
  currentWidth: number;
  onResize: (key: keyof ChatPaneWidths, nextWidth: number) => void;
  onReset: (key: keyof ChatPaneWidths) => void;
  title?: string;
}

export function PaneResizeHandle({
  paneKey,
  currentWidth,
  onResize,
  onReset,
  title = '左右拖拽调整板块宽度（双击恢复默认）'
}: PaneResizeHandleProps): JSX.Element {
  const [dragging, setDragging] = useState(false);
  const startXRef = useRef(0);
  const startWidthRef = useRef(currentWidth);

  const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    startXRef.current = e.clientX;
    startWidthRef.current = currentWidth;
    setDragging(true);

    const prevCursor = document.body.style.cursor;
    const prevSelect = document.body.style.userSelect;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    const onMove = (ev: MouseEvent) => {
      const delta = ev.clientX - startXRef.current;
      onResize(paneKey, startWidthRef.current + delta);
    };

    const onUp = () => {
      setDragging(false);
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevSelect;
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  return (
    <div
      role='separator'
      aria-orientation='vertical'
      title={title}
      onMouseDown={handleMouseDown}
      onDoubleClick={() => onReset(paneKey)}
      className='hidden md:flex group relative w-0 shrink-0 items-center justify-center select-none z-30'
    >
      {/* 宽热区 (10px)，鼠标轻松捕获拖拽 */}
      <div className='absolute inset-y-0 -left-[5px] w-[10px] cursor-col-resize flex items-center justify-center'>
        {/* 视觉分隔线：默认 1px 边框色，悬停或拖拽时高亮推特蓝 */}
        <div
          className={`h-full transition-all duration-150 ${
            dragging
              ? 'w-[3px] bg-[#1D9BF0]'
              : 'w-[1px] bg-[#EFF3F4] dark:bg-[#2F3336] group-hover:w-[3px] group-hover:bg-[#1D9BF0]/80'
          }`}
        />
        {/* 居中手柄胶囊指示器 */}
        <div
          className={`pointer-events-none absolute h-8 w-1.5 rounded-full transition-opacity duration-150 ${
            dragging
              ? 'opacity-100 bg-[#1D9BF0]'
              : 'opacity-0 group-hover:opacity-100 bg-[#1D9BF0]'
          }`}
        />
      </div>
    </div>
  );
}
