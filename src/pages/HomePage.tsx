import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { normalizePost } from '../lib/normalizePost';
import { fetchSubredditListing, type ListingSort, type TopTimeRange } from '../lib/redditApi';
import { SkeletonLoader } from '../components/SkeletonLoader';
import { RenderMedia } from '../components/media/RenderMedia';
import { useUiSettings } from '../lib/uiSettings';
import { useNearEndLoadMore } from '../lib/usePostListingFeed';
import { isPostSaved, toggleSavedPost } from '../lib/localLibrary';
import type { NormalizedPost } from '../types/reddit';

type MediaFilter = 'all' | 'images' | 'videos' | 'text';

const SORT_TABS: Array<{ value: ListingSort; label: string }> = [
  { value: 'hot', label: 'Hot' },
  { value: 'new', label: 'New' },
  { value: 'top', label: 'Top' },
];

const TIME_RANGES: Array<{ value: TopTimeRange; label: string }> = [
  { value: 'hour', label: 'Past hour' },
  { value: 'day', label: 'Past 24 hours' },
  { value: 'week', label: 'Past week' },
  { value: 'month', label: 'Past month' },
  { value: 'year', label: 'Past year' },
  { value: 'all', label: 'All time' },
];

const MEDIA_FILTERS: Array<{ value: MediaFilter; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'images', label: 'Images' },
  { value: 'videos', label: 'Videos' },
  { value: 'text', label: 'Text' },
];

function matchesFilter(post: NormalizedPost, filter: MediaFilter): boolean {
  if (filter === 'all') {
    return true;
  }
  const type = post.media.type;
  if (filter === 'images') {
    return type === 'image' || type === 'gallery';
  }
  if (filter === 'videos') {
    return type === 'video' || type === 'external';
  }
  return type === 'text' || type === 'link';
}

function formatTimeAgo(createdUtc: number): string {
  const seconds = Math.max(1, Math.floor(Date.now() / 1000 - createdUtc));
  if (seconds < 60) {
    return `${seconds}s ago`;
  }
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    return `${minutes}m ago`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return `${hours}h ago`;
  }
  const days = Math.floor(hours / 24);
  if (days < 30) {
    return `${days}d ago`;
  }
  const months = Math.floor(days / 30);
  if (months < 12) {
    return `${months}mo ago`;
  }
  return `${Math.floor(months / 12)}y ago`;
}

function formatCount(value: number): string {
  if (value >= 1000) {
    return `${(value / 1000).toFixed(1).replace(/\.0$/, '')}k`;
  }
  return String(value);
}

function avatarHue(name: string): number {
  let hash = 0;
  for (let index = 0; index < name.length; index += 1) {
    hash = (hash * 31 + name.charCodeAt(index)) % 360;
  }
  return hash;
}

function TrendingCard({ post }: { post: NormalizedPost }) {
  const [saved, setSaved] = useState(() => isPostSaved(post.id));
  const [shareDone, setShareDone] = useState(false);
  const detailPath = `/r/${post.subreddit}/comments/${post.id}`;
  const hasMedia = post.media.type !== 'text' && post.media.type !== 'link';
  const selfText = post.selfText.trim();

  const onShare = async () => {
    const shareUrl = `https://www.reddit.com${post.permalink}`;
    try {
      if (navigator.share) {
        await navigator.share({ title: post.title, url: shareUrl });
      } else {
        await navigator.clipboard.writeText(shareUrl);
      }
      setShareDone(true);
      window.setTimeout(() => setShareDone(false), 1400);
    } catch {
      // Share cancelled or clipboard unavailable.
    }
  };

  return (
    <article className="trending-card">
      <header className="trending-card-header">
        <span
          className="trending-card-avatar"
          aria-hidden="true"
          style={{ background: `hsl(${avatarHue(post.subreddit)} 55% 42%)` }}
        >
          {post.subreddit.charAt(0).toUpperCase()}
        </span>
        <Link to={`/r/${post.subreddit}`} className="trending-card-subreddit">
          r/{post.subreddit}
        </Link>
        <span aria-hidden="true">·</span>
        <span>{formatTimeAgo(post.createdUtc)}</span>
        <span aria-hidden="true">·</span>
        <Link to={`/u/${post.author}`} className="trending-card-author">
          u/{post.author}
        </Link>
      </header>
      <Link to={detailPath} state={{ fallbackPost: post }} className="trending-card-body">
        {hasMedia ? (
          <div className="trending-card-media">
            <RenderMedia post={post} mode="shorts" />
          </div>
        ) : (
          <div className="trending-card-media trending-card-media-text">
            <span aria-hidden="true">📄</span>
          </div>
        )}
        <h3 className="trending-card-title">{post.title}</h3>
        {selfText && (
          <p className="trending-card-preview">
            {selfText.length > 180 ? `${selfText.slice(0, 180)}…` : selfText}
          </p>
        )}
      </Link>
      <footer className="trending-card-actions">
        <span className="trending-card-stat" title="Score">
          ↑ {formatCount(post.score)}
        </span>
        <Link to={detailPath} className="trending-card-stat" title="Comments">
          💬 {formatCount(post.numComments)}
        </Link>
        <button
          type="button"
          className="trending-card-icon-button"
          aria-pressed={saved}
          aria-label={saved ? 'Remove from saved posts' : 'Save post'}
          title={saved ? 'Saved' : 'Save'}
          onClick={() => setSaved(toggleSavedPost(post))}
        >
          <svg width="17" height="17" viewBox="0 0 24 24" fill={saved ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M6 3h12v18l-6-4-6 4z" />
          </svg>
        </button>
        <button
          type="button"
          className={shareDone ? 'trending-card-icon-button trending-card-icon-success' : 'trending-card-icon-button'}
          aria-label="Share post"
          title="Share"
          onClick={onShare}
        >
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <circle cx="18" cy="5" r="3" />
            <circle cx="6" cy="12" r="3" />
            <circle cx="18" cy="19" r="3" />
            <line x1="8.6" y1="10.5" x2="15.4" y2="6.5" />
            <line x1="8.6" y1="13.5" x2="15.4" y2="17.5" />
          </svg>
        </button>
      </footer>
    </article>
  );
}

export function HomePage() {
  const [sort, setSort] = useState<ListingSort>('hot');
  const [topTimeRange, setTopTimeRange] = useState<TopTimeRange>('day');
  const [filter, setFilter] = useState<MediaFilter>('all');
  const [trendingPosts, setTrendingPosts] = useState<NormalizedPost[]>([]);
  const [trendingLoading, setTrendingLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [visibleCount, setVisibleCount] = useState(6);
  const [after, setAfter] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [currentSource, setCurrentSource] = useState<'popular' | 'all'>('popular');

  const {
    settings: { loadMoreMode, fallbackMediaSource },
  } = useUiSettings();

  useEffect(() => {
    let ignore = false;

    async function loadTrendingPosts() {
      setTrendingLoading(true);
      setLoadError(false);
      setVisibleCount(6);

      try {
        let result = await fetchSubredditListing('popular', { sort, topTimeRange });
        if (!ignore) {
          setCurrentSource('popular');
        }

        if (result.posts.length === 0) {
          result = await fetchSubredditListing('all', { sort, topTimeRange });
          if (!ignore) {
            setCurrentSource('all');
          }
        }

        if (!ignore) {
          setTrendingPosts(result.posts.map(normalizePost));
          setAfter(result.after);
        }
      } catch {
        try {
          const result = await fetchSubredditListing('all', { sort, topTimeRange });
          if (!ignore) {
            setCurrentSource('all');
            setTrendingPosts(result.posts.map(normalizePost));
            setAfter(result.after);
          }
        } catch {
          if (!ignore) {
            setTrendingPosts([]);
            setAfter(null);
            setLoadError(true);
          }
        }
      } finally {
        if (!ignore) {
          setTrendingLoading(false);
        }
      }
    }

    loadTrendingPosts();

    return () => {
      ignore = true;
    };
  }, [sort, topTimeRange, fallbackMediaSource]);

  const loadMore = async () => {
    if (!after || loadingMore) {
      return;
    }

    setLoadingMore(true);

    try {
      const result = await fetchSubredditListing(currentSource, { sort, topTimeRange, after });
      setTrendingPosts((prev) => [...prev, ...result.posts.map(normalizePost)]);
      setAfter(result.after);
      setVisibleCount((prev) => prev + 6);
    } catch {
      // Keep existing posts on error
    } finally {
      setLoadingMore(false);
    }
  };

  const filteredPosts = useMemo(
    () => trendingPosts.filter((post) => matchesFilter(post, filter)),
    [trendingPosts, filter],
  );

  const visiblePosts = useMemo(
    () => filteredPosts.slice(0, visibleCount),
    [filteredPosts, visibleCount],
  );

  const hasMore = Boolean(after) || visibleCount < filteredPosts.length;

  const handleLoadMore = () => {
    const nextCount = visibleCount + 6;
    if (nextCount > filteredPosts.length && after) {
      loadMore();
    } else {
      setVisibleCount(nextCount);
    }
  };

  const { nearEndRef, triggerIndex } = useNearEndLoadMore({
    after: hasMore ? 'has-more' : null,
    loadingMore,
    disabled: loadMoreMode === 'button',
    itemCount: visiblePosts.length,
    loadMore: handleLoadMore,
  });

  return (
    <section className="home-page trending-page">
      <header className="trending-header">
        <h2>Trending</h2>
        <div className="trending-toolbar">
          <div className="trending-tabs" role="tablist" aria-label="Sort trending posts">
            {SORT_TABS.map((tab) => (
              <button
                key={tab.value}
                type="button"
                role="tab"
                aria-selected={sort === tab.value}
                className={sort === tab.value ? 'trending-tab trending-tab-active' : 'trending-tab'}
                onClick={() => setSort(tab.value)}
              >
                {tab.label}
              </button>
            ))}
          </div>
          {sort === 'top' && (
            <select
              className="trending-time-range"
              value={topTimeRange}
              onChange={(event) => setTopTimeRange(event.target.value as TopTimeRange)}
              aria-label="Top time range"
            >
              {TIME_RANGES.map((range) => (
                <option key={range.value} value={range.value}>
                  {range.label}
                </option>
              ))}
            </select>
          )}
          <div className="trending-filters" role="group" aria-label="Filter by media type">
            {MEDIA_FILTERS.map((mediaFilter) => (
              <button
                key={mediaFilter.value}
                type="button"
                aria-pressed={filter === mediaFilter.value}
                className={
                  filter === mediaFilter.value
                    ? 'trending-filter trending-filter-active'
                    : 'trending-filter'
                }
                onClick={() => setFilter(mediaFilter.value)}
              >
                {mediaFilter.label}
              </button>
            ))}
          </div>
        </div>
      </header>

      {trendingLoading ? (
        <div className="trending-grid">
          <SkeletonLoader kind="post-card" count={6} />
        </div>
      ) : loadError && trendingPosts.length === 0 ? (
        <p className="trending-empty">Could not load trending posts. Try browsing a community from the sidebar.</p>
      ) : (
        <>
          {visiblePosts.length > 0 ? (
            <div className="trending-grid">
              {visiblePosts.map((post, index) => (
                <div key={post.id} className="trending-grid-item">
                  {index === triggerIndex && hasMore && (
                    <div ref={nearEndRef} className="near-end-trigger" />
                  )}
                  <TrendingCard post={post} />
                </div>
              ))}
            </div>
          ) : (
            <p className="trending-empty">No loaded posts match this filter. Try another filter or load more posts.</p>
          )}
          <div className="trending-actions">
            {hasMore && (
              <button
                type="button"
                className="home-search-submit"
                style={{ margin: 0, padding: '0.5rem 1.5rem', height: 'auto' }}
                disabled={loadingMore}
                onClick={handleLoadMore}
              >
                {loadingMore ? 'Loading...' : 'Load more posts'}
              </button>
            )}
            <Link to="/r/popular" className="home-trending-more" style={{ margin: 0 }}>
              Browse more popular posts →
            </Link>
          </div>
        </>
      )}
    </section>
  );
}
