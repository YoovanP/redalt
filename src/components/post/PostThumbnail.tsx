import { useEffect, useState } from 'react';
import type { NormalizedPost } from '../../types/reddit';

function getThumbnail(post: NormalizedPost): string | undefined {
  const { media } = post;
  if (media.type === 'image') return media.sources?.[0]?.url ?? media.url;
  if (media.type === 'video') return media.posterUrl;
  if (media.type === 'external') return media.thumbnailUrl;
  if (media.type === 'gallery') {
    const first = media.items[0];
    if (first?.type === 'image') return first.sources?.[0]?.url ?? first.url;
    if (first?.type === 'video') return first.posterUrl;
  }
  return undefined;
}

export function PostThumbnail({ post }: { post: NormalizedPost }) {
  const url = getThumbnail(post);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [url]);

  if (!url || failed) {
    return (
      <div className="post-thumbnail-placeholder" aria-hidden="true">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
          <path d="M4 6h16M4 10h16M4 14h10" />
        </svg>
      </div>
    );
  }

  return (
    <img
      className="post-thumbnail"
      src={url}
      alt=""
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
    />
  );
}
