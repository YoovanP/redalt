import { useState } from 'react';
import { Link } from 'react-router-dom';
import { isPostSaved, toggleSavedPost } from '../lib/localLibrary';
import { MarkdownText } from './MarkdownText';
import { RenderMedia } from './media/RenderMedia';
import { PostActionIcon } from './PostActionIcon';
import { useUiSettings, type CardMode } from '../lib/uiSettings';
import type { NormalizedPost } from '../types/reddit';

type PostCardProps = {
  post: NormalizedPost;
  cardMode?: CardMode;
};

const PREVIEW_TEXT_LIMIT = 320;

function formatTimestamp(seconds: number): string {
  return new Date(seconds * 1000).toLocaleString();
}

export function PostCard({ post, cardMode = 'default' }: PostCardProps) {
  const {
    settings: { openInNewTab },
  } = useUiSettings();
  const [shareState, setShareState] = useState<'idle' | 'done' | 'error'>('idle');
  const [saved, setSaved] = useState(() => isPostSaved(post.id));
  const [showFullText, setShowFullText] = useState(false);
  const [showContentInfo, setShowContentInfo] = useState(false);
  const isContentOnly = cardMode === 'content-only';
  const showInfoBlock = !isContentOnly || showContentInfo;

  const trimmedSelfText = post.selfText.trim();
  const isLongText = trimmedSelfText.length > PREVIEW_TEXT_LIMIT;
  const textClassName =
    isLongText && !showFullText
      ? 'self-text-markdown self-text-collapsed self-text-preview'
      : 'self-text-markdown self-text-preview';
  const postDetailPath = `/r/${post.subreddit}/comments/${post.id}`;
  const postRouteState = { fromSubreddit: post.subreddit, fallbackPost: post };

  const rememberSubredditScroll = () => {
    if (openInNewTab) {
      return;
    }

    try {
      sessionStorage.setItem(`redalt.subreddit.scroll.${post.subreddit}`, String(window.scrollY));
      sessionStorage.setItem(`redalt.subreddit.restore.${post.subreddit}`, '1');
    } catch {
      // Ignore storage failures.
    }
  };

  const onShare = async () => {
    const shareUrl = `https://www.reddit.com${post.permalink}`;

    try {
      if (navigator.share) {
        await navigator.share({
          title: post.title,
          url: shareUrl,
        });
      } else {
        await navigator.clipboard.writeText(shareUrl);
      }

      setShareState('done');
      window.setTimeout(() => setShareState('idle'), 1400);
    } catch {
      setShareState('error');
      window.setTimeout(() => setShareState('idle'), 1400);
    }
  };

  return (
    <article className={`post-card post-card-${cardMode}`}>
      {showInfoBlock && (
        <header>
          <h2>
            <Link
              to={postDetailPath}
              state={postRouteState}
              onClick={rememberSubredditScroll}
              target={openInNewTab ? '_blank' : undefined}
              rel={openInNewTab ? 'noopener noreferrer' : undefined}
            >
              {post.title}
            </Link>
          </h2>
          {post.flairText && <p className="post-flair">{post.flairText}</p>}
          <p className="meta">
            <Link to={`/u/${post.author}`}>u/{post.author}</Link> · {post.score} points · {post.numComments} comments · {formatTimestamp(post.createdUtc)}
            {post.isNsfw ? ' · NSFW' : ''}
          </p>
        </header>
      )}

      <RenderMedia post={post} />

      {trimmedSelfText && post.media.type !== 'text' && (
        <div>
          <MarkdownText text={trimmedSelfText} className={textClassName} />
          {isLongText && (
            <button
              type="button"
              className="text-toggle"
              onClick={() => setShowFullText((current) => !current)}
            >
              {showFullText ? 'Show less' : 'Show more'}
            </button>
          )}
        </div>
      )}

      {isContentOnly && !showContentInfo && (
        <button
          type="button"
          className="content-info-toggle"
          onClick={() => setShowContentInfo(true)}
        >
          Tap to show info
        </button>
      )}

      {showInfoBlock && (
        <footer className="post-actions">
          <Link
            className="post-action-button post-action-icon-button"
            to={postDetailPath}
            state={postRouteState}
            onClick={rememberSubredditScroll}
            target={openInNewTab ? '_blank' : undefined}
            rel={openInNewTab ? 'noopener noreferrer' : undefined}
            aria-label="View comments"
            title="Comments"
          >
            <PostActionIcon name="comments" />
          </Link>
          <button
            type="button"
            className={`post-action-button post-action-icon-button${
              shareState === 'done'
                ? ' post-action-icon-success'
                : shareState === 'error'
                  ? ' post-action-icon-error'
                  : ''
            }`}
            onClick={onShare}
            aria-label={
              shareState === 'done'
                ? 'Post shared'
                : shareState === 'error'
                  ? 'Share failed'
                  : 'Share post'
            }
            title={
              shareState === 'done'
                ? 'Shared'
                : shareState === 'error'
                  ? 'Failed to share'
                  : 'Share'
            }
          >
            <PostActionIcon
              name={shareState === 'done' ? 'check' : shareState === 'error' ? 'alert' : 'share'}
            />
          </button>
          <button
            type="button"
            className="post-action-button post-action-icon-button"
            onClick={() => setSaved(toggleSavedPost(post))}
            aria-label={saved ? 'Unsave post' : 'Save post'}
            aria-pressed={saved}
            title={saved ? 'Unsave' : 'Save'}
          >
            <PostActionIcon name="bookmark" filled={saved} />
          </button>
          <a
            className="post-action-button post-action-icon-button"
            href={`https://www.reddit.com${post.permalink}`}
            target="_blank"
            rel="noreferrer"
            aria-label="Open on Reddit"
            title="Open on Reddit"
          >
            <PostActionIcon name="globe" />
          </a>
          <a
            className="post-action-button post-action-icon-button"
            href={post.outboundUrl}
            target="_blank"
            rel="noreferrer"
            aria-label="Open source"
            title="Open source"
          >
            <PostActionIcon name="external" />
          </a>

          {isContentOnly && (
            <button
              type="button"
              className="post-action-button post-action-icon-button"
              onClick={() => setShowContentInfo(false)}
              aria-label="Hide post info"
              title="Hide info"
            >
              <PostActionIcon name="eye-off" />
            </button>
          )}
        </footer>
      )}
    </article>
  );
}
