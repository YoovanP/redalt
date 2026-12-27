import { useEffect, useRef } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import type { ListingSort, TopTimeRange } from '../lib/redditApi';
import { SortControls } from './SortControls';
import { ThemeSwitcher } from './ThemeSwitcher';
import { useUiSettings } from '../lib/uiSettings';

function getValidatedSort(input: string | null): ListingSort {
  if (input === 'hot' || input === 'new' || input === 'rising' || input === 'top') {
    return input;
  }

  return 'hot';
}

function getValidatedTopTimeRange(input: string | null): TopTimeRange {
  if (
    input === 'hour' ||
    input === 'day' ||
    input === 'week' ||
    input === 'month' ||
    input === 'year' ||
    input === 'all'
  ) {
    return input;
  }

  return 'day';
}

function supportsSortControls(pathname: string): boolean {
  return /^\/r\/[^/]+\/?$/i.test(pathname) || /^\/(?:u|user)\/[^/]+\/?$/i.test(pathname);
}

type FeedSettingsProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

export function FeedSettings({ open, onOpenChange }: FeedSettingsProps) {
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const { settings, updateSettings } = useUiSettings();
  const setOpen = onOpenChange;
  const rootRef = useRef<HTMLElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const lastFocusedRef = useRef<HTMLElement | null>(null);
  const sort = getValidatedSort(searchParams.get('sort'));
  const topTimeRange = getValidatedTopTimeRange(searchParams.get('t'));
  const canSort = supportsSortControls(location.pathname);

  const onSortChange = (nextSort: ListingSort) => {
    const nextParams = new URLSearchParams(searchParams);
    nextParams.set('sort', nextSort);

    if (nextSort !== 'top') {
      nextParams.delete('t');
    } else if (!nextParams.get('t')) {
      nextParams.set('t', 'day');
    }

    setSearchParams(nextParams);
  };

  const onTopTimeRangeChange = (nextRange: TopTimeRange) => {
    const nextParams = new URLSearchParams(searchParams);
    nextParams.set('sort', 'top');
    nextParams.set('t', nextRange);
    setSearchParams(nextParams);
  };

  useEffect(() => {
    setOpen(false);
  }, [location.pathname, setOpen]);

  useEffect(() => {
    if (!open) {
      return;
    }

    lastFocusedRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focusFrame = window.requestAnimationFrame(() => panelRef.current?.focus());

    const onPointerDown = (event: MouseEvent | TouchEvent) => {
      const target = event.target as Node | null;
      const element = target instanceof Element ? target : null;

      // The mobile bottom-nav Settings button toggles the panel itself.
      if (element?.closest('.bottom-nav button')) {
        return;
      }

      if (target && rootRef.current && !rootRef.current.contains(target)) {
        setOpen(false);
      }
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        lastFocusedRef.current?.focus();
      }
    };

    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('touchstart', onPointerDown, { passive: true });
    document.addEventListener('keydown', onKeyDown);

    return () => {
      window.cancelAnimationFrame(focusFrame);
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('touchstart', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, setOpen]);

  return (
    <section ref={rootRef} className="feed-settings-menu">
      <button
        type="button"
        className="menu-toggle"
        aria-controls="feed-settings-panel"
        aria-label="Open feed settings"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        ☰
      </button>

      {open && (
        <div
          ref={panelRef}
          id="feed-settings-panel"
          className="feed-settings-panel"
          role="dialog"
          aria-label="Feed settings"
          tabIndex={-1}
        >
          <ThemeSwitcher />

          {canSort && (
            <SortControls
              sort={sort}
              topTimeRange={topTimeRange}
              onSortChange={onSortChange}
              onTopTimeRangeChange={onTopTimeRangeChange}
            />
          )}

          <label>
            <input
              type="checkbox"
              checked={settings.autoplayVideos}
              onChange={(event) => updateSettings({ autoplayVideos: event.target.checked })}
            />
            Autoplay videos
          </label>

          <label>
            <input
              type="checkbox"
              checked={settings.autoplayWithAudio}
              onChange={(event) => updateSettings({ autoplayWithAudio: event.target.checked })}
            />
            Autoplay with audio
          </label>

          <label>
            Columns
            <select
              value={settings.columns}
              onChange={(event) => updateSettings({ columns: Number(event.target.value) })}
            >
              <option value={1}>1</option>
              <option value={2}>2</option>
              <option value={3}>3</option>
              <option value={4}>4</option>
            </select>
          </label>

          <label>
            Card mode
            <select
              value={settings.cardMode}
              onChange={(event) =>
                updateSettings({ cardMode: event.target.value as 'default' | 'compact' | 'content-only' })
              }
            >
              <option value="default">Default</option>
              <option value="compact">Compact</option>
              <option value="content-only">Content only</option>
            </select>
          </label>

          <label>
            <input
              type="checkbox"
              checked={settings.videoFeedMode}
              onChange={(event) => updateSettings({ videoFeedMode: event.target.checked })}
            />
            Media feed mode
          </label>

          <label>
            <input
              type="checkbox"
              checked={settings.persistentHeader}
              onChange={(event) => updateSettings({ persistentHeader: event.target.checked })}
            />
            Sticky header
          </label>

          <label>
            <input
              type="checkbox"
              checked={settings.openInNewTab}
              onChange={(event) => updateSettings({ openInNewTab: event.target.checked })}
            />
            Open posts in new tab
          </label>

          <label>
            Media source
            <select
              value={settings.fallbackMediaSource}
              onChange={(event) =>
                updateSettings({ fallbackMediaSource: event.target.value as 'instance' | 'reddit' })
              }
            >
              <option value="instance">Redlib instance HLS/proxy (privacy)</option>
              <option value="reddit">Original CDN/provider embeds</option>
            </select>
          </label>

          <label>
            Load more posts
            <select
              value={settings.loadMoreMode}
              onChange={(event) =>
                updateSettings({ loadMoreMode: event.target.value as 'scroll' | 'button' })
              }
            >
              <option value="scroll">Automatically (Infinite scroll)</option>
              <option value="button">With a button (Click to load)</option>
            </select>
          </label>
        </div>
      )}
    </section>
  );
}
