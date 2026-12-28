import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { StateView } from '../components/StateView';
import { useUiSettings } from '../lib/uiSettings';
import {
  clearSavedPosts,
  clearWatchHistory,
  getSavedPosts,
  getWatchHistory,
  removeSavedPost,
  type LibraryItem,
} from '../lib/localLibrary';
import type { NormalizedPost } from '../types/reddit';
import { PostActionIcon } from '../components/PostActionIcon';

type LibraryPageProps = {
  mode: 'saved' | 'history';
};

function formatTimestamp(seconds: number): string {
  return new Date(seconds * 1000).toLocaleString();
}

function formatRecordedAt(item: LibraryItem, mode: 'saved' | 'history'): string {
  const stamp = mode === 'saved' ? item.savedAt : item.viewedAt;

  if (!stamp) {
    return '';
  }

  return new Date(stamp).toLocaleString();
}

function getFallbackPost(item: LibraryItem): NormalizedPost {
  return {
    id: item.id,
    name: item.name,
    title: item.title,
    author: item.author,
    subreddit: item.subreddit,
    permalink: item.permalink,
    score: item.score,
    numComments: item.numComments,
    createdUtc: item.createdUtc,
    selfText: '',
    isNsfw: item.isNsfw,
    outboundUrl: item.outboundUrl,
    media: { type: 'link', outboundUrl: item.outboundUrl },
  };
}

export function LibraryPage({ mode }: LibraryPageProps) {
  const {
    settings: { openInNewTab },
  } = useUiSettings();
  const [items, setItems] = useState<LibraryItem[]>([]);

  const refresh = useCallback(() => {
    setItems(mode === 'saved' ? getSavedPosts() : getWatchHistory());
  }, [mode]);

  useEffect(() => {
    refresh();

    const onStorage = () => {
      refresh();
    };

    window.addEventListener('storage', onStorage);

    return () => {
      window.removeEventListener('storage', onStorage);
    };
  }, [refresh]);

  const clearAll = () => {
    if (mode === 'saved') {
      clearSavedPosts();
    } else {
      clearWatchHistory();
    }

    refresh();
  };

  const title = mode === 'saved' ? 'Saved posts' : 'Watch history';

  if (items.length === 0) {
    return <StateView kind="empty" message={`No ${mode} posts yet.`} />;
  }

  return (
    <section className="library-page">
      <div className="library-header">
        <h2>{title}</h2>
        <button type="button" className="load-more" onClick={clearAll}>
          Clear all
        </button>
      </div>

      <div className="library-list">
        {items.map((item) => (
          <article key={item.id} className="library-item">
            <h3>
              <Link
                to={`/r/${item.subreddit}/comments/${item.id}`}
                state={{ fallbackPost: getFallbackPost(item) }}
                target={openInNewTab ? '_blank' : undefined}
                rel={openInNewTab ? 'noopener noreferrer' : undefined}
              >
                {item.title}
              </Link>
            </h3>
            <p className="meta">
              <Link to={`/u/${item.author}`}>u/{item.author}</Link> · r/{item.subreddit} · {item.score} points ·{' '}
              {item.numComments} comments · {formatTimestamp(item.createdUtc)}
              {item.isNsfw ? ' · NSFW' : ''}
            </p>
            <p className="meta">{mode === 'saved' ? 'Saved' : 'Viewed'}: {formatRecordedAt(item, mode)}</p>

            <div className="post-actions">
              <Link
                className="post-action-button post-action-icon-button"
                to={`/r/${item.subreddit}/comments/${item.id}`}
                state={{ fallbackPost: getFallbackPost(item) }}
                target={openInNewTab ? '_blank' : undefined}
                rel={openInNewTab ? 'noopener noreferrer' : undefined}
                aria-label="Open in RedAlt"
                title="Open in RedAlt"
              >
                <PostActionIcon name="book-open" />
              </Link>
              <a
                className="post-action-button post-action-icon-button"
                href={`https://www.reddit.com${item.permalink}`}
                target="_blank"
                rel="noreferrer"
                aria-label="Open on Reddit"
                title="Open on Reddit"
              >
                <PostActionIcon name="globe" />
              </a>
              <a
                className="post-action-button post-action-icon-button"
                href={item.outboundUrl}
                target="_blank"
                rel="noreferrer"
                aria-label="Open source"
                title="Open source"
              >
                <PostActionIcon name="external" />
              </a>
              {mode === 'saved' && (
                <button
                  type="button"
                  className="post-action-button post-action-icon-button"
                  onClick={() => {
                    removeSavedPost(item.id);
                    refresh();
                  }}
                  aria-label="Remove from saved"
                  title="Remove"
                >
                  <PostActionIcon name="trash" />
                </button>
              )}
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}
