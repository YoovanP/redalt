import { FormEvent, useEffect, useState } from 'react';
import { Link, NavLink, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { CustomFeedBuilder } from './components/CustomFeedBuilder';
import { ErrorBoundary } from './components/ErrorBoundary';
import { FeedSettings } from './components/FeedSettings';
import { SubredditSwitcher } from './components/SubredditSwitcher';
import { UiSettingsProvider, useUiSettings } from './lib/uiSettings';
import { CUSTOM_FEED_UPDATE_EVENT, readCustomFeedSubreddits } from './lib/customFeed';
import { HomePage } from './pages/HomePage';
import { LibraryPage } from './pages/LibraryPage';
import { PostDetailPage } from './pages/PostDetailPage';
import { SearchPage } from './pages/SearchPage';
import { SubredditPage } from './pages/SubredditPage';
import { UserPage } from './pages/UserPage';

const QUICK_SUBREDDITS = [
  'mildlyinfuriating',
  'pics',
  'videos',
  'todayilearned',
  'technology',
  'worldnews',
  'funny',
  'AskReddit',
];

function currentSubreddit(pathname: string): string {
  const match = pathname.match(/^\/r\/([^/]+)/i);
  return match?.[1] ?? '';
}

function sidebarLinkClass({ isActive }: { isActive: boolean }): string {
  return isActive ? 'sidebar-link sidebar-link-active' : 'sidebar-link';
}

function bottomNavClass({ isActive }: { isActive: boolean }): string {
  return isActive ? 'bottom-nav-item bottom-nav-item-active' : 'bottom-nav-item';
}

function TrendingIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <polyline points="3 17 9 11 13 15 21 7" />
      <polyline points="15 7 21 7 21 13" />
    </svg>
  );
}

function SearchIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="11" cy="11" r="7" />
      <line x1="21" y1="21" x2="16.65" y2="16.65" />
    </svg>
  );
}

function BookmarkIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M6 3h12v18l-6-4-6 4z" />
    </svg>
  );
}

function HistoryIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <polyline points="12 7 12 12 15.5 14" />
    </svg>
  );
}

function SettingsIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <line x1="4" y1="7" x2="20" y2="7" />
      <circle cx="9" cy="7" r="2.2" fill="var(--panel)" />
      <line x1="4" y1="12" x2="20" y2="12" />
      <circle cx="15" cy="12" r="2.2" fill="var(--panel)" />
      <line x1="4" y1="17" x2="20" y2="17" />
      <circle cx="7" cy="17" r="2.2" fill="var(--panel)" />
    </svg>
  );
}

function MenuIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
      <line x1="4" y1="7" x2="20" y2="7" />
      <line x1="4" y1="12" x2="20" y2="12" />
      <line x1="4" y1="17" x2="20" y2="17" />
    </svg>
  );
}

function SidebarCommunities({ current }: { current: string }) {
  const [customSubreddits, setCustomSubreddits] = useState(() => readCustomFeedSubreddits());

  useEffect(() => {
    const onUpdate = () => setCustomSubreddits(readCustomFeedSubreddits());
    window.addEventListener(CUSTOM_FEED_UPDATE_EVENT, onUpdate);
    return () => window.removeEventListener(CUSTOM_FEED_UPDATE_EVENT, onUpdate);
  }, []);

  const communities = Array.from(new Set([...customSubreddits, ...QUICK_SUBREDDITS]));

  return (
    <div className="sidebar-communities">
      <h2 className="sidebar-heading">Communities</h2>
      <ul className="sidebar-community-list">
        {communities.map((name) => (
          <li key={name}>
            <NavLink to={`/r/${name}`} className={sidebarLinkClass}>
              r/{name}
            </NavLink>
          </li>
        ))}
      </ul>
      <CustomFeedBuilder currentSubreddit={current} />
    </div>
  );
}

export default function App() {
  return (
    <UiSettingsProvider>
      <AppLayout />
    </UiSettingsProvider>
  );
}

function AppLayout() {
  const location = useLocation();
  const navigate = useNavigate();
  const subreddit = currentSubreddit(location.pathname);
  const [apiStatus, setApiStatus] = useState<{ level: 'warn' | 'error'; message: string } | null>(null);
  const [query, setQuery] = useState('');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const {
    settings: { persistentHeader, videoFeedMode },
    updateSettings,
  } = useUiSettings();

  useEffect(() => {
    const onApiStatus = (event: Event) => {
      const detail = (event as CustomEvent<{ level: 'ok' | 'warn' | 'error'; message: string }>).detail;

      if (!detail) {
        return;
      }

      if (detail.level === 'ok') {
        setApiStatus(null);
        return;
      }

      setApiStatus({
        level: detail.level,
        message: detail.message,
      });
    };

    window.addEventListener('redalt-api-status', onApiStatus);

    return () => {
      window.removeEventListener('redalt-api-status', onApiStatus);
    };
  }, []);

  useEffect(() => {
    setMobileNavOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    const updateHeaderOffset = () => {
      const topbar = document.querySelector<HTMLElement>('.topbar');
      const bottom = topbar ? topbar.getBoundingClientRect().bottom : 0;
      const offset = Math.max(12, Math.round(bottom + 8));
      document.documentElement.style.setProperty('--redalt-header-bottom', `${offset}px`);
    };

    updateHeaderOffset();

    const observer =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(updateHeaderOffset) : null;
    document.querySelectorAll('.topbar, .api-status-banner').forEach((element) => {
      observer?.observe(element);
    });

    window.addEventListener('resize', updateHeaderOffset);
    window.addEventListener('scroll', updateHeaderOffset, { passive: true });

    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', updateHeaderOffset);
      window.removeEventListener('scroll', updateHeaderOffset);
    };
  }, [apiStatus, persistentHeader]);

  const onSearchSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const nextQuery = query.trim();
    if (!nextQuery) {
      return;
    }
    navigate(`/search?q=${encodeURIComponent(nextQuery)}`);
  };

  return (
    <div className="app-shell">
      {apiStatus && (
        <div className={`api-status-banner api-status-${apiStatus.level}`} role="status" aria-live="polite">
          <span>{apiStatus.message}</span>
          <button type="button" onClick={() => setApiStatus(null)}>
            Dismiss
          </button>
        </div>
      )}

      <header className={`topbar${persistentHeader ? ' topbar-sticky' : ''}`}>
        <button
          type="button"
          className="mobile-menu-button"
          aria-label={mobileNavOpen ? 'Close navigation' : 'Open navigation'}
          aria-expanded={mobileNavOpen}
          onClick={() => setMobileNavOpen((value) => !value)}
        >
          <MenuIcon />
        </button>
        <Link to="/" className="topbar-brand">
          <span className="topbar-logo" aria-hidden="true">
            R
          </span>
          <span>RedAlt</span>
        </Link>
        <form className="topbar-search" role="search" onSubmit={onSearchSubmit}>
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search posts, communities, users..."
            aria-label="Search RedAlt"
          />
        </form>
        <div className="topbar-controls">
          {videoFeedMode && (
            <label className="media-mode-inline-toggle">
              <input
                type="checkbox"
                checked={videoFeedMode}
                onChange={(event) => updateSettings({ videoFeedMode: event.target.checked })}
              />
              Media feed mode
            </label>
          )}
          <SubredditSwitcher initialSubreddit={subreddit} />
          <FeedSettings open={settingsOpen} onOpenChange={setSettingsOpen} />
        </div>
      </header>

      {mobileNavOpen && (
        <div className="sidebar-backdrop" onClick={() => setMobileNavOpen(false)} aria-hidden="true" />
      )}

      <div className="shell-body">
        <aside
          className={mobileNavOpen ? 'sidebar sidebar-open' : 'sidebar'}
          onClick={(event) => {
            if ((event.target as HTMLElement).closest('a')) {
              setMobileNavOpen(false);
            }
          }}
        >
          <nav className="sidebar-nav" aria-label="Primary">
            <NavLink to="/" end className={sidebarLinkClass}>
              Trending
            </NavLink>
            <NavLink to="/saved" className={sidebarLinkClass}>
              Saved
            </NavLink>
            <NavLink to="/history" className={sidebarLinkClass}>
              History
            </NavLink>
          </nav>
          <SidebarCommunities current={subreddit} />
        </aside>

        <main className="shell-main">
          <ErrorBoundary>
            <Routes>
              <Route path="/" element={<HomePage />} />
              <Route path="/r/:name" element={<SubredditPage />} />
              <Route path="/r/:name/comments/:id" element={<PostDetailPage />} />
              <Route path="/r/:name/comments/:id/:slug" element={<PostDetailPage />} />
              <Route path="/u/:username" element={<UserPage />} />
              <Route path="/user/:username" element={<UserPage />} />
              <Route path="/search" element={<SearchPage />} />
              <Route path="/saved" element={<LibraryPage mode="saved" />} />
              <Route path="/history" element={<LibraryPage mode="history" />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </ErrorBoundary>
        </main>
      </div>

      <nav className="bottom-nav" aria-label="Mobile navigation">
        <NavLink to="/" end className={bottomNavClass}>
          <TrendingIcon />
          <span>Trending</span>
        </NavLink>
        <NavLink to="/search" className={bottomNavClass}>
          <SearchIcon />
          <span>Search</span>
        </NavLink>
        <NavLink to="/saved" className={bottomNavClass}>
          <BookmarkIcon />
          <span>Saved</span>
        </NavLink>
        <NavLink to="/history" className={bottomNavClass}>
          <HistoryIcon />
          <span>History</span>
        </NavLink>
        <button
          type="button"
          className="bottom-nav-item"
          aria-expanded={settingsOpen}
          aria-controls="feed-settings-panel"
          onClick={() => setSettingsOpen((value) => !value)}
        >
          <SettingsIcon />
          <span>Settings</span>
        </button>
      </nav>
    </div>
  );
}
