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
          <FeedSettings />
        </div>
      </header>

      <div className="shell-body">
        <aside className="sidebar">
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
    </div>
  );
}
