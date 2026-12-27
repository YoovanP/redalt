export type RedditProxyEnv = Record<string, string | undefined>;

export type OfficialOAuthMode = 'none' | 'provided-token' | 'refresh-token' | 'app-only' | 'anon-client';

export type CachedOfficialTokenEntry = {
  value: string;
  expiresAt: number;
};

export type OfficialTokenCacheAdapter = {
  get(cacheKey: string): Promise<CachedOfficialTokenEntry | null> | CachedOfficialTokenEntry | null;
  set(cacheKey: string, entry: CachedOfficialTokenEntry, ttlSeconds: number): Promise<void> | void;
  delete?(cacheKey: string): Promise<void> | void;
};

// This surface is intentionally configuration-focused, rather than an upstream
// liveness probe. It tells an operator whether a deployed gateway has the
// pieces required for the reliable OAuth path without revealing credentials.
export type RedditProxyStatus = {
  service: 'redalt-reddit-gateway';
  status: 'ready' | 'degraded';
  generatedAt: string;
  oauth: {
    configured: boolean;
    mode: OfficialOAuthMode;
    accessTokenCached: boolean;
  };
  fallbacks: {
    publicInstances: boolean;
    publicInstanceDiscovery: boolean;
    mirror: boolean;
    legacyScrape: boolean;
  };
  responseCacheEntries: number;
};
// This is deliberately an honest, stable identifier. Reddit's API terms require
// authenticated access where applicable; pretending to be a first-party mobile
// client made the anonymous fallback both brittle and difficult to operate.
export const REDDIT_PROXY_USER_AGENT = 'web:RedAlt:0.2.0 (public read-only client)';
// Kept as an export alias while deployments upgrade their shared proxy module.
export const REDDIT_MOBILE_USER_AGENT = REDDIT_PROXY_USER_AGENT;

type RedditProxyOptions = {
  cloudflareProxyBase?: string;
  userAgentFallback?: string;
  enableMirrorFallback?: boolean;
  tokenCache?: OfficialTokenCacheAdapter;
};

type PublicInstanceCache = {
  urls: string[];
  expiresAt: number;
};

type PublicInstanceHealth = {
  failureCount: number;
  retryAfter: number;
};

type CachedSuccessResponse = {
  body: string;
  status: number;
  headers: Record<string, string>;
  expiresAt: number;
};

type CachedOfficialAccessToken = {
  cacheKey: string;
  value: string;
  expiresAt: number;
};

type InFlightOfficialAccessToken = {
  cacheKey: string;
  promise: Promise<string | null>;
  rejectedToken?: string;
};

type PublicInstanceRequest = {
  path: string;
  method: 'json' | 'rss' | 'html';
};

type MediaPref = 'instance' | 'reddit';

// Anonymous JSON is a best-effort degraded path. One attempt is enough: cycling
// through three nearly identical hosts only turns a blocked request into a wait.
const UPSTREAM_HOSTS = ['https://www.reddit.com'];
const OFFICIAL_REDDIT_API_BASE = 'https://oauth.reddit.com';
const OFFICIAL_REDDIT_TOKEN_URL = 'https://www.reddit.com/api/v1/access_token';
const OFFICIAL_TOKEN_TIMEOUT_MS = 2500;
// Reddit caps an installed_client/access_token lifetime at 86_400s, so a cache
// entry that claims to outlive that window is corrupt or poisoned. Refusing it
// keeps a bad writer from pinning a bogus token across every cold isolate.
const OFFICIAL_TOKEN_CACHE_MAX_VALUE_LENGTH = 4096;
const OFFICIAL_TOKEN_CACHE_MAX_FUTURE_MS = (86_400 + 300) * 1000;
const OFFICIAL_REDDIT_REQUEST_TIMEOUT_MS = 4000;
const DIRECT_REDDIT_REQUEST_TIMEOUT_MS = 2500;
const PROXY_LISTING_DEADLINE_MS = 10000;
const PROXY_DETAIL_DEADLINE_MS = 12000;
// Reddit's edge blocks bursts of requests from one IP, even with honest user
// agents. Space out requests to Reddit-owned hosts so a normal browse flow
// (listing -> detail -> pagination) stays below the burst threshold.
const REDDIT_OWNED_HOST_SUFFIXES = ['reddit.com', 'redd.it', 'redditstatic.com', 'redditmedia.com'];
const REDDIT_OWNED_REQUEST_SPACING_MS = 300;
const MAX_PUBLIC_INSTANCE_CANDIDATES = 3;
const PUBLIC_INSTANCE_LIST_URLS = [
  'https://raw.githubusercontent.com/redlib-org/redlib-instances/main/instances.json',
  'https://raw.githubusercontent.com/libreddit/libreddit-instances/master/instances.json',
];
const PUBLIC_INSTANCE_FAILURE_BASE_COOLDOWN_MS = 60 * 1000;
const PUBLIC_INSTANCE_FAILURE_MAX_COOLDOWN_MS = 15 * 60 * 1000;
const MIRROR_REQUEST_TIMEOUT_MS = 3500;
const MIRROR_ATTEMPT_ROUNDS = 2;
const MIRROR_RETRY_DELAY_MS = 350;
// One shared Cache-Control for every success response so each path advertises
// identical CDN behaviour: brief browser freshness, a short shared-cache TTL,
// and stale-while-revalidate / stale-if-error windows that let an edge cache
// keep serving (and quietly refresh, or ride out an upstream outage) instead
// of stampeding into a Reddit block window. Failure and 429 paths keep their
// own shorter or no-store directives because a transient block must not be
// pinned at the edge.
const SUCCESS_CACHE_CONTROL = 'public, max-age=30, s-maxage=120, stale-while-revalidate=300, stale-if-error=3600';
// The OAuth path keeps `private`: deployments using a user-authorized refresh
// token could in principle surface user-scoped payloads through an allowed
// path, so gateway-served OAuth responses must never be pinned by a shared
// cache. The freshness directives are otherwise identical.
const OAUTH_SUCCESS_CACHE_CONTROL = 'private, max-age=30, s-maxage=120, stale-while-revalidate=300, stale-if-error=3600';
const SUCCESS_RESPONSE_CACHE_TTL_MS = 10 * 60 * 1000;
// How long an expired success stays servable as a stale last resort when
// every live source fails. Keeps the LRU bound meaningful while letting a
// Reddit block window ride out on slightly old content.
const SUCCESS_RESPONSE_STALE_MAX_AGE_MS = 60 * 60 * 1000;
const SUCCESS_RESPONSE_CACHE_MAX_ENTRIES = 64;
const SUCCESS_RESPONSE_CACHE_MAX_BODY_BYTES = 1024 * 1024;
const REDLIB_DETAIL_ENRICH_CONCURRENCY = 4;
const REDLIB_DETAIL_ENRICH_TIMEOUT_MS = 1800;
const REDLIB_LISTING_DETAIL_ENRICH_MAX_ITEMS = 8;
// The listing deadline is 10s and the detail deadline 12s. Reddit answers
// blocks fast (a 403 arrives in well under a second); a full-stage timeout
// only burns the budget when upstream hangs, and every second spent there is
// a second the mirrors and public instances never get. Keep the stages tight:
// HTML 3s + RSS 3s leaves roughly 3.5s of mirror runway inside the deadline.
const OLD_REDDIT_HTML_FALLBACK_TIMEOUT_MS = 3000;
const OLD_REDDIT_DETAIL_ENRICH_TIMEOUT_MS = 6000;
// Upgrading a flat RSS/mirror comment thread costs one old.reddit HTML read;
// keep that read tight so the detail journey deadline still has room to spare.
const OLD_REDDIT_FLAT_DETAIL_ENRICH_TIMEOUT_MS = 3500;
const COMMENT_THREAD_GOOD_PAYLOAD_SCORE = 70;
const CROSSPOST_MEDIA_MAX_DEPTH = 3;
const CROSSPOST_MEDIA_MAX_ITEMS = 4;
const MEDIA_SOURCE_URL_FIELDS = ['url', 'u', 'mp4', 'gif', 'hlsUrl', 'dashUrl', 'hls_url', 'dash_url'] as const;
const PUBLIC_INSTANCE_BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36';
const STATIC_PUBLIC_INSTANCES = [
  // Known-good Redlib HTML instance that was serving public listings without a
  // browser challenge when this list was last reviewed (2026-09-10).
  'https://redlib.ducks.party',
  'https://redlib.perennialte.ch',
  'https://redlib.r4fo.com',
  'https://red.artemislena.eu',
  'https://redlib.cow.rip',
  'https://redlib.privacyredirect.com',
  'https://redlib.nadeko.net',
  'https://redlib.orangenet.cc',
  'https://redlib-1.privadency.com',
  'https://redlib-2.privadency.com',
  'https://redlib-3.privadency.com',
  'https://redlib.privadency.com',
  'https://redlib.catsarch.com',
  'https://eddrit.com',
  'https://lr.vern.cc',
  'https://teddit.net',
  'https://teddit.ggc-project.de',
  'https://teddit.kavin.rocks',
  'https://teddit.zaggy.nl',
  'https://teddit.namazso.eu',
  'https://teddit.nautolan.racing',
  'https://teddit.tinfoil-hat.net',
  'https://teddit.domain.glass',
  'https://www.troddit.com',
  'https://troddit.com',
];

let publicInstanceCache: PublicInstanceCache | null = null;
const publicInstanceHealth = new Map<string, PublicInstanceHealth>();
const successfulResponseCache = new Map<string, CachedSuccessResponse>();
// In-flight upstream journeys, keyed by the exact cacheKey the success cache
// uses, so a fresh-cache hit, a single-flight join, and a recorded success all
// agree on identity.
const inFlightUpstreamRequests = new Map<string, Promise<Response>>();
let cachedOfficialAccessToken: CachedOfficialAccessToken | null = null;
let officialAccessTokenRequest: InFlightOfficialAccessToken | null = null;

function getSuccessCacheSavedAt(cached: CachedSuccessResponse): number {
  return cached.expiresAt - SUCCESS_RESPONSE_CACHE_TTL_MS;
}

// Fresh entries answer lookup. Expired entries stay for a bounded stale window
// so that a full upstream outage (Reddit block plus throttled mirrors) can
// still serve the last good response instead of a hard error.
function getCachedSuccessResponse(cacheKey: string): Response | null {
  const cached = successfulResponseCache.get(cacheKey);

  if (!cached) {
    return null;
  }

  if (cached.expiresAt <= Date.now()) {
    return null;
  }

  successfulResponseCache.delete(cacheKey);
  successfulResponseCache.set(cacheKey, cached);

  const headers = new Headers(cached.headers);
  headers.set('X-RedAlt-Cache', 'hit');
  return new Response(cached.body, { status: cached.status, headers });
}

function getStaleSuccessResponse(cacheKey: string): Response | null {
  const cached = successfulResponseCache.get(cacheKey);

  if (!cached) {
    return null;
  }

  if (Date.now() - getSuccessCacheSavedAt(cached) > SUCCESS_RESPONSE_STALE_MAX_AGE_MS) {
    successfulResponseCache.delete(cacheKey);
    return null;
  }

  successfulResponseCache.delete(cacheKey);
  successfulResponseCache.set(cacheKey, cached);

  const headers = new Headers(cached.headers);
  headers.set('X-RedAlt-Cache', 'stale');

  // Only shorten the cache window for public entries. A response stored under
  // a private policy (user-scoped OAuth) must never be re-served as publicly
  // cacheable, so its original Cache-Control is preserved verbatim.
  if (!/\b(?:private|no-store)\b/i.test(headers.get('Cache-Control') ?? '')) {
    headers.set('Cache-Control', 'public, max-age=15, s-maxage=30');
  }

  return new Response(cached.body, { status: cached.status, headers });
}

async function rememberSuccessfulResponse(cacheKey: string, response: Response): Promise<Response> {
  if (!response.ok || !isJsonContentType(response.headers.get('content-type'))) {
    return response;
  }

  const body = await response.text();
  const headers = Object.fromEntries(response.headers.entries());
  const now = Date.now();

  for (const [key, cached] of successfulResponseCache) {
    if (now - getSuccessCacheSavedAt(cached) > SUCCESS_RESPONSE_STALE_MAX_AGE_MS) {
      successfulResponseCache.delete(key);
    }
  }

  if (new TextEncoder().encode(body).byteLength <= SUCCESS_RESPONSE_CACHE_MAX_BODY_BYTES) {
    successfulResponseCache.delete(cacheKey);

    while (successfulResponseCache.size >= SUCCESS_RESPONSE_CACHE_MAX_ENTRIES) {
      const oldestKey = successfulResponseCache.keys().next().value;

      if (typeof oldestKey !== 'string') {
        break;
      }

      successfulResponseCache.delete(oldestKey);
    }

    successfulResponseCache.set(cacheKey, {
      body,
      status: response.status,
      headers,
      expiresAt: now + SUCCESS_RESPONSE_CACHE_TTL_MS,
    });
  }

  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: new Headers(headers),
  });
}

export function isAllowedRedditPath(upstreamPath: string): boolean {
  const rawPath = upstreamPath.split('?')[0] || '/';

  if (!rawPath.startsWith('/') || rawPath.startsWith('//')) {
    return false;
  }

  let normalizedPath = rawPath;

  try {
    for (let pass = 0; pass < 3; pass += 1) {
      const decoded = decodeURIComponent(normalizedPath);

      if (decoded === normalizedPath) {
        break;
      }

      normalizedPath = decoded;
    }
  } catch {
    return false;
  }

  if (
    normalizedPath.startsWith('//') ||
    normalizedPath.includes('//') ||
    /[\\\u0000-\u001f\u007f]/.test(normalizedPath) ||
    normalizedPath.split('/').some((segment) => segment === '.' || segment === '..')
  ) {
    return false;
  }

  return (
    /^\/r\/[^/]+(?:\/.*)?$/.test(normalizedPath) ||
    /^\/user\/[^/]+(?:\/.*)?$/.test(normalizedPath) ||
    /^\/subreddits\/[^/]+(?:\/.*)?$/.test(normalizedPath) ||
    /^\/users\/[^/]+(?:\/.*)?$/.test(normalizedPath) ||
    normalizedPath === '/search.json' ||
    normalizedPath === '/api/search_reddit_names.json'
  );
}

// The frontend appends `redalt_media=reddit` to request which media host to serve from.
// It must be read once and stripped before any upstream/fallback URL is built so it never
// leaks to Reddit/Redlib or fragments caches.
function extractMediaPref(upstreamPath: string): { pref: MediaPref; cleanPath: string } {
  const [path, rawQuery = ''] = upstreamPath.split('?');

  if (!rawQuery.includes('redalt_media')) {
    return { pref: 'instance', cleanPath: upstreamPath };
  }

  const params = new URLSearchParams(rawQuery);
  const pref: MediaPref = params.get('redalt_media') === 'reddit' ? 'reddit' : 'instance';
  params.delete('redalt_media');
  const query = params.toString();

  return { pref, cleanPath: query ? `${path}?${query}` : path };
}

// Maps a Redlib-served media path back to the original Reddit CDN, preserving the signed
// query. Only same-instance still-image paths are rewritten; video/stream paths (/vid, /hls)
// and anything not hosted on the serving instance are left untouched.
function rewriteRedlibImageUrl(url: string, instanceHost: string): string {
  let parsed: URL;

  try {
    parsed = new URL(url);
  } catch {
    return url;
  }

  if (parsed.hostname.toLowerCase() !== instanceHost) {
    return url;
  }

  const path = parsed.pathname;
  const search = parsed.search;

  if (/^\/(?:vid|hls)\//i.test(path)) {
    return url;
  }

  const externalPre = path.match(/^\/preview\/external-pre\/(.+)$/i);
  if (externalPre) {
    return `https://external-preview.redd.it/${externalPre[1]}${search}`;
  }

  const pre = path.match(/^\/preview\/pre\/(.+)$/i);
  if (pre) {
    return `https://preview.redd.it/${pre[1]}${search}`;
  }

  const img = path.match(/^\/img\/(.+)$/i);
  if (img) {
    return `https://i.redd.it/${img[1]}${search}`;
  }

  return url;
}

function rewriteRedlibVideoUrl(url: string, instanceHost: string): string {
  let path = url;
  let search = '';

  try {
    const parsed = new URL(url);
    if (parsed.hostname.toLowerCase() !== instanceHost) {
      return url;
    }
    path = parsed.pathname;
    search = parsed.search;
  } catch {
    const qIdx = url.indexOf('?');
    if (qIdx >= 0) {
      path = url.slice(0, qIdx);
      search = url.slice(qIdx);
    }
  }

  // Rewrite HLS: /hls/foo/HLSPlaylist.m3u8 -> https://v.redd.it/foo/HLSPlaylist.m3u8
  const hlsMatch = path.match(/^\/hls\/([^/]+)\/(.+)$/i);
  if (hlsMatch) {
    return `https://v.redd.it/${hlsMatch[1]}/${hlsMatch[2]}${search}`;
  }

  // Rewrite /vid/ (3-segment new Redlib): /vid/foo/DASH/360.mp4 -> https://v.redd.it/foo/DASH_360.mp4
  const vid3Match = path.match(/^\/vid\/([^/]+)\/([^/]+)\/([^/]+)$/i);
  if (vid3Match) {
    return `https://v.redd.it/${vid3Match[1]}/${vid3Match[2]}_${vid3Match[3]}${search}`;
  }

  // Rewrite /vid/ (2-segment old Redlib): /vid/foo/360.mp4 -> https://v.redd.it/foo/DASH_360.mp4
  const vid2Match = path.match(/^\/vid\/([^/]+)\/([^/]+)$/i);
  if (vid2Match) {
    const segment2 = vid2Match[2].toLowerCase();

    if (segment2.startsWith('dash_') || segment2.startsWith('cmaf_')) {
      return `https://v.redd.it/${vid2Match[1]}/${vid2Match[2]}${search}`;
    }

    const prefix = segment2 === 'cmaf' ? 'CMAF' : 'DASH';
    const size = segment2 === 'cmaf' ? '1080.mp4' : vid2Match[2];
    return `https://v.redd.it/${vid2Match[1]}/${prefix}_${size}${search}`;
  }

  return url;
}

// When the user prefers the Reddit CDN, rewrite still-image fields and video fields
// in the reconstructed payload.
function applyMediaSourcePreference(payload: unknown, base: string, pref: MediaPref): unknown {
  if (pref !== 'reddit' || !payload) {
    return payload;
  }

  let instanceHost: string;

  try {
    instanceHost = new URL(base).hostname.toLowerCase();
  } catch {
    return payload;
  }

  const isVideoPath = (urlStr: string): boolean => {
    try {
      const pathname = new URL(urlStr, base).pathname;
      return pathname.startsWith('/vid/') || pathname.startsWith('/hls/');
    } catch {
      return false;
    }
  };

  const rewriteMediaValue = (value: unknown): unknown => {
    if (typeof value !== 'string' || !value) {
      return value;
    }

    return isVideoPath(value)
      ? rewriteRedlibVideoUrl(value, instanceHost)
      : rewriteRedlibImageUrl(value, instanceHost);
  };

  const rewriteSource = (value: unknown): void => {
    if (!isNonEmptyRecord(value)) {
      return;
    }

    for (const key of MEDIA_SOURCE_URL_FIELDS) {
      if (typeof value[key] === 'string') {
        value[key] = rewriteMediaValue(value[key]);
      }
    }
  };

  const rewriteMediaObject = (value: unknown): void => {
    if (!isNonEmptyRecord(value)) {
      return;
    }

    if (isNonEmptyRecord(value.reddit_video)) {
      for (const key of ['fallback_url', 'hls_url', 'dash_url']) {
        if (typeof value.reddit_video[key] === 'string') {
          value.reddit_video[key] = rewriteRedlibVideoUrl(value.reddit_video[key], instanceHost);
        }
      }
    }

    if (isNonEmptyRecord(value.oembed) && typeof value.oembed.thumbnail_url === 'string') {
      value.oembed.thumbnail_url = rewriteMediaValue(value.oembed.thumbnail_url);
    }
  };

  const rewritten = new Set<Record<string, unknown>>();
  const rewriteData = (data: Record<string, unknown> | undefined, depth = 0): void => {
    if (!data || depth > CROSSPOST_MEDIA_MAX_DEPTH || rewritten.has(data)) {
      return;
    }

    rewritten.add(data);

    if (typeof data.url === 'string') {
      data.url = rewriteMediaValue(data.url) as string;
    }

    if (typeof data.url_overridden_by_dest === 'string') {
      data.url_overridden_by_dest = rewriteMediaValue(data.url_overridden_by_dest) as string;
    }

    if (typeof data.thumbnail === 'string') {
      data.thumbnail = rewriteMediaValue(data.thumbnail) as string;
    }

    if (isNonEmptyRecord(data.preview) && Array.isArray(data.preview.images)) {
      for (const image of data.preview.images) {
        if (!isNonEmptyRecord(image)) {
          continue;
        }

        rewriteSource(image.source);

        if (Array.isArray(image.resolutions)) {
          for (const resolution of image.resolutions) {
            rewriteSource(resolution);
          }
        }

        if (isNonEmptyRecord(image.variants)) {
          for (const variant of Object.values(image.variants)) {
            if (isNonEmptyRecord(variant)) {
              rewriteSource(variant.source);
            }
          }
        }
      }
    }

    if (isNonEmptyRecord(data.preview) && isNonEmptyRecord(data.preview.reddit_video_preview)) {
      for (const key of ['fallback_url', 'hls_url', 'dash_url']) {
        if (typeof data.preview.reddit_video_preview[key] === 'string') {
          data.preview.reddit_video_preview[key] = rewriteRedlibVideoUrl(
            data.preview.reddit_video_preview[key],
            instanceHost,
          );
        }
      }
    }

    if (isNonEmptyRecord(data.media_metadata)) {
      for (const metadata of Object.values(data.media_metadata)) {
        if (!isNonEmptyRecord(metadata)) {
          continue;
        }

        rewriteSource(metadata);
        rewriteSource(metadata.s);

        if (Array.isArray(metadata.p)) {
          for (const preview of metadata.p) {
            rewriteSource(preview);
          }
        }
      }
    }

    rewriteMediaObject(data.media);
    rewriteMediaObject(data.secure_media);

    if (depth < CROSSPOST_MEDIA_MAX_DEPTH && Array.isArray(data.crosspost_parent_list)) {
      for (const crosspost of data.crosspost_parent_list.slice(0, CROSSPOST_MEDIA_MAX_ITEMS)) {
        if (isNonEmptyRecord(crosspost)) {
          rewriteData(crosspost, depth + 1);
        }
      }
    }
  };

  const listings = Array.isArray(payload) ? payload : [payload];
  for (const listing of listings) {
    for (const child of listingChildren(listing)) {
      rewriteData(child.data);
    }
  }

  return payload;
}

function envValue(env: RedditProxyEnv | undefined, key: string): string {
  return env?.[key]?.trim() ?? '';
}

function proxyDebugLog(env: RedditProxyEnv | undefined, message: string): void {
  if (envValue(env, 'REDDIT_PROXY_DEBUG') === 'true') {
    console.error(`[redalt-proxy] ${message}`);
  }
}

function hasOfficialRedditAccess(env: RedditProxyEnv | undefined): boolean {
  return getOfficialOAuthMode(env) !== 'none';
}

function getOfficialOAuthMode(env: RedditProxyEnv | undefined): OfficialOAuthMode {
  if (envValue(env, 'REDDIT_OAUTH_ACCESS_TOKEN')) {
    return 'provided-token';
  }

  if (!envValue(env, 'REDDIT_CLIENT_ID') || !envValue(env, 'REDDIT_CLIENT_SECRET')) {
    // The installed-app grant needs no secret: it lets an operator supply a
    // single client id (e.g. one shipped by a third-party client) and receive
    // an anonymous token. This is NOT sanctioned by Reddit's API terms — it
    // is an explicit opt-in for personal, read-only use and can stop working
    // or get the credential rotated without notice.
    if (envValue(env, 'REDDIT_ANON_CLIENT_ID')) {
      return 'anon-client';
    }

    return 'none';
  }

  return envValue(env, 'REDDIT_REFRESH_TOKEN') ? 'refresh-token' : 'app-only';
}

export function getRedditProxyStatus(
  env: RedditProxyEnv | undefined,
  options: RedditProxyOptions = {},
): RedditProxyStatus {
  const mode = getOfficialOAuthMode(env);
  const cacheKey = mode === 'provided-token' || mode === 'none' ? '' : getOfficialTokenCacheKey(env);
  const accessTokenCached = Boolean(
    cacheKey && cachedOfficialAccessToken?.cacheKey === cacheKey && cachedOfficialAccessToken.expiresAt > Date.now(),
  );

  return {
    service: 'redalt-reddit-gateway',
    status: mode === 'none' ? 'degraded' : 'ready',
    generatedAt: new Date().toISOString(),
    oauth: {
      configured: mode !== 'none',
      mode,
      accessTokenCached,
    },
    fallbacks: {
      publicInstances: publicInstanceFallbackEnabled(env),
      publicInstanceDiscovery: publicInstanceDiscoveryEnabled(env),
      mirror: mirrorFallbackEnabled(env, options),
      legacyScrape: legacyScrapeFallbackEnabled(env),
    },
    responseCacheEntries: successfulResponseCache.size,
  };
}

function getOfficialTokenCacheKey(env: RedditProxyEnv | undefined): string {
  const clientId = envValue(env, 'REDDIT_CLIENT_ID') || envValue(env, 'REDDIT_ANON_CLIENT_ID');

  if (getOfficialOAuthMode(env) === 'anon-client') {
    const deviceId = envValue(env, 'REDDIT_ANON_DEVICE_ID') || 'default';
    return `${clientId}:anon:${deviceId}`;
  }

  const refreshToken = envValue(env, 'REDDIT_REFRESH_TOKEN');
  return `${clientId}:${refreshToken ? 'refresh' : 'client'}`;
}

function buildRedditRequestHeaders(
  mode: OfficialOAuthMode,
  userAgent: string,
  anonDeviceId?: string,
  bearerToken?: string,
): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'User-Agent': userAgent,
  };
  if (mode === 'anon-client' && anonDeviceId) {
    headers['X-Reddit-Device-Id'] = anonDeviceId;
    headers['Client-Vendor-Id'] = anonDeviceId;
  }
  if (bearerToken) {
    headers.Authorization = `Bearer ${bearerToken}`;
  }
  return headers;
}

async function requestOfficialRedditAccessToken(
  env: RedditProxyEnv | undefined,
  options: RedditProxyOptions,
  cacheKey: string,
): Promise<string | null> {
  const clientId = envValue(env, 'REDDIT_CLIENT_ID') || envValue(env, 'REDDIT_ANON_CLIENT_ID');
  const clientSecret = envValue(env, 'REDDIT_CLIENT_SECRET');

  if (!clientId) {
    return null;
  }

  try {
    const refreshToken = envValue(env, 'REDDIT_REFRESH_TOKEN');
    let form: URLSearchParams;

    if (!clientSecret) {
      // Anonymous installed-app grant: no secret, an anonymous device token.
      // Used only when the operator explicitly opts into REDDIT_ANON_CLIENT_ID.
      form = new URLSearchParams({
        grant_type: 'https://oauth.reddit.com/grants/installed_client',
        device_id: envValue(env, 'REDDIT_ANON_DEVICE_ID') || 'DO_NOT_TRACK_THIS_DEVICE',
      });
    } else if (refreshToken) {
      form = new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken });
    } else {
      form = new URLSearchParams({ grant_type: 'client_credentials' });
    }

    const authorization = btoa(`${clientId}:${clientSecret ?? ''}`);
    const tokenRequestHeaders = buildRedditRequestHeaders(
      getOfficialOAuthMode(env),
      getProxyUserAgent(env, options),
      envValue(env, 'REDDIT_ANON_DEVICE_ID'),
    );
    tokenRequestHeaders.Authorization = `Basic ${authorization}`;
    tokenRequestHeaders['Content-Type'] = 'application/x-www-form-urlencoded';
    const response = await fetchWithTimeout(
      OFFICIAL_REDDIT_TOKEN_URL,
      {
        method: 'POST',
        headers: tokenRequestHeaders,
        body: form,
      },
      OFFICIAL_TOKEN_TIMEOUT_MS,
    );

    if (!response.ok || !isJsonContentType(response.headers.get('content-type'))) {
      return null;
    }

    const payload = (await response.json()) as { access_token?: unknown; expires_in?: unknown };
    const accessToken = typeof payload.access_token === 'string' ? payload.access_token.trim() : '';

    if (!accessToken) {
      return null;
    }

    const parsedExpiresIn = typeof payload.expires_in === 'number' ? payload.expires_in : Number(payload.expires_in);
    const expiresInMs = Number.isFinite(parsedExpiresIn)
      ? Math.max(60, Math.min(parsedExpiresIn, 86_400)) * 1000
      : 3_600_000;

    const expiresAt = Date.now() + Math.max(30_000, expiresInMs - 90_000);

    cachedOfficialAccessToken = {
      cacheKey,
      value: accessToken,
      // Avoid issuing a request with a token that is about to expire in transit.
      expiresAt,
    };

    try {
      const ttlSeconds = Math.max(30, Math.floor((expiresAt - Date.now()) / 1000));
      await options.tokenCache?.set(cacheKey, { value: accessToken, expiresAt }, ttlSeconds);
    } catch {
      // Token caching is an optional optimization; persistence failures must
      // never break a freshly acquired token.
    }

    return accessToken;
  } catch {
    return null;
  }
}

async function getOfficialRedditAccessToken(
  env: RedditProxyEnv | undefined,
  options: RedditProxyOptions,
  signal?: AbortSignal,
  rejectedToken?: string,
): Promise<string | null> {
  const suppliedToken = envValue(env, 'REDDIT_OAUTH_ACCESS_TOKEN');

  if (suppliedToken) {
    return signal?.aborted ? null : suppliedToken;
  }

  const clientId = envValue(env, 'REDDIT_CLIENT_ID') || envValue(env, 'REDDIT_ANON_CLIENT_ID');
  const clientSecret = envValue(env, 'REDDIT_CLIENT_SECRET');

  // The anonymous installed-app grant is secret-less and deliberately
  // opt-in; it must not be silently treated as a broken app-only setup.
  if (!clientId || (!clientSecret && !envValue(env, 'REDDIT_ANON_CLIENT_ID')) || signal?.aborted) {
    return null;
  }

  const cacheKey = getOfficialTokenCacheKey(env);

  if (!rejectedToken) {
    if (cachedOfficialAccessToken?.cacheKey === cacheKey && cachedOfficialAccessToken.expiresAt > Date.now()) {
      return cachedOfficialAccessToken.value;
    }

    if (options.tokenCache) {
      try {
        const entry = await options.tokenCache.get(cacheKey);
        const now = Date.now();

        if (
          entry &&
          typeof entry.value === 'string' &&
          entry.value.trim() &&
          entry.value.length <= OFFICIAL_TOKEN_CACHE_MAX_VALUE_LENGTH &&
          Number.isFinite(entry.expiresAt) &&
          entry.expiresAt > now &&
          entry.expiresAt - now <= OFFICIAL_TOKEN_CACHE_MAX_FUTURE_MS
        ) {
          cachedOfficialAccessToken = {
            cacheKey,
            value: entry.value,
            expiresAt: entry.expiresAt,
          };
          return entry.value;
        }
      } catch {
        // Optional external cache failures fall through to a live exchange.
      }
    }
  } else {
    if (
      cachedOfficialAccessToken?.cacheKey === cacheKey &&
      cachedOfficialAccessToken.value !== rejectedToken &&
      cachedOfficialAccessToken.expiresAt > Date.now()
    ) {
      return cachedOfficialAccessToken.value;
    }

    if (
      officialAccessTokenRequest?.cacheKey === cacheKey &&
      officialAccessTokenRequest.rejectedToken === rejectedToken
    ) {
      const accessToken = await officialAccessTokenRequest.promise;
      return signal?.aborted ? null : accessToken;
    }

    if (cachedOfficialAccessToken?.cacheKey === cacheKey) {
      cachedOfficialAccessToken = null;
    }

    try {
      await options.tokenCache?.delete?.(cacheKey);
    } catch {
      // Invalidation is best effort; the forced exchange below still runs.
    }

    // Another concurrent 401 refresh may have finished while delete awaited.
    if (
      cachedOfficialAccessToken?.cacheKey === cacheKey &&
      cachedOfficialAccessToken.value !== rejectedToken &&
      cachedOfficialAccessToken.expiresAt > Date.now()
    ) {
      return cachedOfficialAccessToken.value;
    }
  }

  if (signal?.aborted) {
    return null;
  }

  const existingRequest = officialAccessTokenRequest;
  const canReuseRequest =
    existingRequest?.cacheKey === cacheKey &&
    (!rejectedToken || existingRequest.rejectedToken === rejectedToken);

  let request = canReuseRequest ? existingRequest.promise : null;

  if (!request) {
    request = requestOfficialRedditAccessToken(env, options, cacheKey);
    officialAccessTokenRequest = {
      cacheKey,
      promise: request,
      rejectedToken,
    };

    // Token exchange deliberately has its own timeout, independent from an
    // individual page navigation. That lets concurrent cold requests share a
    // single exchange instead of amplifying a cold start into several calls.
    void request.then(() => {
      if (officialAccessTokenRequest?.promise === request) {
        officialAccessTokenRequest = null;
      }
    });
  }

  const accessToken = await request;
  return signal?.aborted ? null : accessToken;
}

async function fetchViaOfficialRedditApi(
  upstreamPath: string,
  env: RedditProxyEnv | undefined,
  options: RedditProxyOptions,
  signal?: AbortSignal,
): Promise<Response | null> {
  if (!hasOfficialRedditAccess(env)) {
    return null;
  }

  const mode = getOfficialOAuthMode(env);
  const userAgent = getProxyUserAgent(env, options);
  const anonDeviceId = envValue(env, 'REDDIT_ANON_DEVICE_ID');
  const successCacheControl = mode === 'anon-client' ? SUCCESS_CACHE_CONTROL : OAUTH_SUCCESS_CACHE_CONTROL;
  let accessToken = await getOfficialRedditAccessToken(env, options, signal);

  if (!accessToken || signal?.aborted) {
    return null;
  }

  try {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await paceRedditOwnedRequest(`${OFFICIAL_REDDIT_API_BASE}${upstreamPath}`, signal);

      const response = await fetchWithTimeout(
        `${OFFICIAL_REDDIT_API_BASE}${upstreamPath}`,
        {
          headers: buildRedditRequestHeaders(mode, userAgent, anonDeviceId, accessToken),
        },
        OFFICIAL_REDDIT_REQUEST_TIMEOUT_MS,
        signal,
      );

      updateRateLimitPacing(response.headers);

      if (response.status === 429) {
        return rateLimitedResponse(response);
      }

      if (response.status === 401 && mode !== 'provided-token' && attempt === 0) {
        const refreshedToken = await getOfficialRedditAccessToken(env, options, signal, accessToken);

        if (!refreshedToken || refreshedToken === accessToken) {
          return null;
        }

        accessToken = refreshedToken;

        if (signal?.aborted) {
          return null;
        }

        continue;
      }

      if (!await hasUsableRedditJsonResponse(response, upstreamPath)) {
        if (response.status === 401 && mode !== 'provided-token') {
          if (cachedOfficialAccessToken?.cacheKey === getOfficialTokenCacheKey(env)) {
            cachedOfficialAccessToken = null;
          }

          // The forced exchange already wrote the rejected token to the shared
          // cache. Leaving it there would re-adopt a dead token in every cold
          // isolate for its whole TTL and burn an upstream request each time.
          try {
            await options.tokenCache?.delete?.(getOfficialTokenCacheKey(env));
          } catch {
            // Invalidation is best effort; this path still ends without a token.
          }
        }

        return null;
      }

      const normalizedResponse = responseFromUpstream(response, successCacheControl);
      normalizedResponse.headers.set('X-RedAlt-Source', 'official-oauth');
      return normalizedResponse;
    }

    return null;
  } catch {
    return null;
  }
}

function getProxyRequestDeadlineMs(upstreamPath: string): number {
  return isCommentThreadPath(upstreamPath) ? PROXY_DETAIL_DEADLINE_MS : PROXY_LISTING_DEADLINE_MS;
}

async function runWithinProxyDeadline<T>(
  upstreamPath: string,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const deadlineId = globalThis.setTimeout(() => controller.abort(), getProxyRequestDeadlineMs(upstreamPath));

  try {
    return await run(controller.signal);
  } finally {
    globalThis.clearTimeout(deadlineId);
  }
}

export async function handleRedditProxyRequest(
  upstreamPath: string,
  env: RedditProxyEnv | undefined,
  options: RedditProxyOptions = {},
): Promise<Response> {
  if (!isAllowedRedditPath(upstreamPath)) {
    return new Response('Invalid Reddit path', {
      status: 400,
      headers: {
        'Cache-Control': 'no-store',
      },
    });
  }

  const { pref: mediaPref, cleanPath } = extractMediaPref(upstreamPath);
  const cacheKey = `${mediaPref}:${cleanPath}`;
  const cachedResponse = getCachedSuccessResponse(cacheKey);

  if (cachedResponse) {
    return cachedResponse;
  }

  // Single-flight dedupe: while one request is walking the fallback chain for
  // this cacheKey, identical concurrent requests join that journey instead of
  // racing it end-to-end and doubling the load on rate-limited sources.
  const inFlightUpstream = inFlightUpstreamRequests.get(cacheKey);

  if (inFlightUpstream) {
    const sharedResponse = await inFlightUpstream;

    // Response bodies are single-use, so every consumer of the shared
    // journey — the joining waiter included — must receive its own clone.
    return sharedResponse.clone();
  }

  const journeyPromise = runWithinProxyDeadline(cleanPath, async (signal) => {
    const officialResponse = await fetchViaOfficialRedditApi(cleanPath, env, options, signal);

    if (officialResponse) {
      return rememberSuccessfulResponse(cacheKey, officialResponse);
    }

    // Retained only for deliberate legacy deployments and focused proxy tests.
    // The primary Vercel/Pages handlers no longer point at another RedAlt host.
    if (options.cloudflareProxyBase && !signal.aborted) {
      const cloudflareResponse = await fetchWithTimeout(
        `${options.cloudflareProxyBase}${cleanPath}`,
        {
          headers: {
            Accept: 'application/json',
            'User-Agent': getProxyUserAgent(env, options),
          },
        },
        DIRECT_REDDIT_REQUEST_TIMEOUT_MS,
        signal,
      ).catch(() => null);

      if (cloudflareResponse && await hasUsableRedditJsonResponse(cloudflareResponse, cleanPath)) {
        return rememberSuccessfulResponse(cacheKey, responseFromUpstream(cloudflareResponse, SUCCESS_CACHE_CONTROL));
      }

      if (cloudflareResponse?.status === 429) {
        return rateLimitedResponse(cloudflareResponse);
      }
    }

    // Working source order matters for real-world reliability. With OAuth
    // configured the official API always leads. Without it, the anonymous
    // JSON endpoint is blocked and public Redlib instances are largely behind
    // anti-bot walls, so the bounded old.reddit/RSS scrape path runs first —
    // it is the one unauthenticated source that works in practice.
    let redditOwnedFailureResponse: Response | null = null;

    // Old Reddit / RSS can be blocked or rate-limited from the gateway IP while
    // independent RSS-to-JSON mirrors can still fetch Reddit from their own
    // addresses, so the mirrors are never gated on a fresh Reddit attempt:
    // after a block, or while the Reddit-owned circuit breaker is cooling down
    // (when the direct path is skipped entirely and immediately), they are the
    // first source that can answer.
    const mirrorsFallback = async (): Promise<Response | null> => {
      if (signal.aborted) {
        return null;
      }

      const jsonFeedProxyResponse = await fetchViaJsonFeedRssProxy(cleanPath, env, options, signal);

      if (jsonFeedProxyResponse) {
        return rememberSuccessfulResponse(cacheKey, jsonFeedProxyResponse);
      }

      // feed2json may have tripped its own cooldown; rss2json has a separate
      // budget, so it is still worth the attempt.
      if (signal.aborted || isMirrorThrottled('rss2json')) {
        return null;
      }

      const rss2JsonResponse = await fetchViaRss2JsonMirror(cleanPath, env, options, signal);

      return rss2JsonResponse ? rememberSuccessfulResponse(cacheKey, rss2JsonResponse) : null;
    };

    // The degraded detail sources (direct Reddit RSS and the RSS-to-JSON
    // mirrors) flatten the comment tree: every comment arrives as a top-level
    // t1 with no replies and no scores. Before handing such a response back,
    // spend one quiet opportunistic read on old.reddit HTML, which still
    // serves the real nested thread. The attempt must never mark the
    // Reddit-owned circuit breaker — the main journey above already made all
    // breaker decisions for this request, and this read is not worth freezing
    // out every other scrape on a shared IP.
    const finalizeLowFidelitySuccess = async (response: Response): Promise<Response> => {
      const cameFromFlatSource =
        response.headers.get('X-RedAlt-Fallback') === 'reddit-rss' ||
        response.headers.get('X-RedAlt-Fallback') === 'reddit-rss-json-proxy';

      if (
        !cameFromFlatSource ||
        !isCommentThreadPath(cleanPath) ||
        !response.ok ||
        signal.aborted ||
        isRedditOwnedCoolingDown()
      ) {
        return rememberSuccessfulResponse(cacheKey, response);
      }

      const enrichedResponse = await enrichFlatDetailFromOldRedditHtml(response, cleanPath, env, options, mediaPref, signal);

      return rememberSuccessfulResponse(cacheKey, enrichedResponse ?? response);
    };

    if (legacyScrapeFallbackEnabled(env) && !signal.aborted) {
      if (!isRedditOwnedCoolingDown()) {
        const oldRedditHtmlResponse = await fetchViaOldRedditHtml(cleanPath, env, options, mediaPref, signal);

        if (oldRedditHtmlResponse) {
          if (oldRedditHtmlResponse.ok) {
            return rememberSuccessfulResponse(cacheKey, oldRedditHtmlResponse);
          }

          redditOwnedFailureResponse = oldRedditHtmlResponse;
        }

        // old.reddit HTML can reject datacenter IPs while RSS still works.
        // Always give RSS one chance before moving on to the mirrors.
        if (!signal.aborted) {
          const redditRssResponse = await fetchViaRedditRss(cleanPath, env, options, signal);

          if (redditRssResponse) {
            if (redditRssResponse.ok) {
              return finalizeLowFidelitySuccess(redditRssResponse);
            }

            // Prefer a rate-limit response over a generic block, but otherwise
            // keep the first hard failure for the final structured response.
            if (!redditOwnedFailureResponse || redditRssResponse.status === 429) {
              redditOwnedFailureResponse = redditRssResponse;
            }
          }
        }
      }

      const mirrorsResponse = await mirrorsFallback();

      if (mirrorsResponse) {
        return finalizeLowFidelitySuccess(mirrorsResponse);
      }
    }

    // The Reddit-owned path is cooling down and no mirror could answer. Serve
    // the stale last-good response for this path if we still have one, else
    // return the structured retryable block signal — never spend the public
    // instance budget on a request that upstream has already refused.
    if (legacyScrapeFallbackEnabled(env) && !redditOwnedFailureResponse && isRedditOwnedCoolingDown()) {
      const staleResponse = getStaleSuccessResponse(cacheKey);

      if (staleResponse) {
        return staleResponse;
      }

      return redditOwnedBlockedResponse();
    }

    const publicInstanceResponse = await fetchViaPublicInstances(cleanPath, env, options, mediaPref, signal);

    if (publicInstanceResponse) {
      return rememberSuccessfulResponse(cacheKey, publicInstanceResponse);
    }

    if (mirrorFallbackEnabled(env, options) && !signal.aborted) {
      const mirrorResponse = await fetchViaAllOrigins(cleanPath, env, options, signal).catch(() => null);

      if (mirrorResponse && await hasUsableRedditJsonResponse(mirrorResponse, cleanPath)) {
        return rememberSuccessfulResponse(cacheKey, responseFromUpstream(mirrorResponse, SUCCESS_CACHE_CONTROL));
      }
    }

    // Anonymous www.reddit.com JSON is a dead last resort: it is almost always
    // WAF-blocked, and each attempt counts against the per-IP burst budget.
    // When the bounded scrape path is active (no OAuth configured), it would
    // only add another request to an already-strained IP, so skip it.
    let fallbackResponse: Response | null = null;

    if (!legacyScrapeFallbackEnabled(env)) {
      for (const host of UPSTREAM_HOSTS) {
        if (signal.aborted) {
          break;
        }

        await paceRedditOwnedRequest(`${host}${cleanPath}`, signal);

        const upstreamResponse = await fetchWithTimeout(
          `${host}${cleanPath}`,
          {
            headers: {
              Accept: 'application/json',
              'User-Agent': getProxyUserAgent(env, options),
            },
          },
          DIRECT_REDDIT_REQUEST_TIMEOUT_MS,
          signal,
        ).catch(() => null);

        if (!upstreamResponse) {
          continue;
        }

        if (upstreamResponse.status === 429) {
          return rateLimitedResponse(upstreamResponse);
        }

        const blockedHtml = await isBlockedHtmlResponse(upstreamResponse);

        if (upstreamResponse.ok && isJsonContentType(upstreamResponse.headers.get('content-type'))) {
          if (await hasUsableRedditJsonResponse(upstreamResponse, cleanPath)) {
            return rememberSuccessfulResponse(cacheKey, responseFromUpstream(upstreamResponse, SUCCESS_CACHE_CONTROL));
          }

          continue;
        }

        if (blockedHtml) {
          fallbackResponse = new Response(
            JSON.stringify({
              error: 'blocked',
              message: 'The available Reddit source rejected this request. Please try again.',
            }),
            {
              status: 403,
              headers: {
                'Content-Type': 'application/json; charset=utf-8',
                'Cache-Control': 'public, max-age=15, s-maxage=30',
              },
            },
          );
          continue;
        }

        if (!fallbackResponse) {
          fallbackResponse = responseFromUpstream(upstreamResponse, 'public, max-age=15, s-maxage=30');
        }
      }
    }

    // Every live source failed. Serve the last good response for this exact
    // path from the instance cache, marked stale, rather than a hard error —
    // except for an explicit 429, where the Retry-After signal must reach the
    // client so pagination pauses and the countdown stays truthful.
    const failureResponse = redditOwnedFailureResponse ?? fallbackResponse;

    if (!failureResponse || failureResponse.status !== 429) {
      const staleResponse = getStaleSuccessResponse(cacheKey);

      if (staleResponse) {
        return staleResponse;
      }
    }

    return redditOwnedFailureResponse ?? fallbackResponse ?? upstreamUnavailableResponse();
  });

  // The stored promise must never reject: joining waiters await it directly,
  // and a rejection would surface as an unhandled rejection (or a host-level
  // 500) for each of them instead of the structured 502 that the journey's
  // own failure path already produces.
  const upstreamPromise = journeyPromise.catch(() => upstreamUnavailableResponse());
  inFlightUpstreamRequests.set(cacheKey, upstreamPromise);

  // Clear the slot once the journey settles so the next cold request gets its
  // own run; the identity check mirrors the token in-flight cleanup and keeps
  // a stale settle from removing an entry that re-registered for this key.
  void upstreamPromise.finally(() => {
    if (inFlightUpstreamRequests.get(cacheKey) === upstreamPromise) {
      inFlightUpstreamRequests.delete(cacheKey);
    }
  });

  return upstreamPromise.then((response) => response.clone());
}

function responseFromUpstream(response: Response, cacheControl: string): Response {
  const headers = new Headers();
  headers.set('Content-Type', response.headers.get('content-type') ?? 'application/json');
  headers.set('Cache-Control', cacheControl);
  const retryAfter = response.headers.get('Retry-After');

  if (retryAfter) {
    headers.set('Retry-After', retryAfter);
  }

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function getRetryAfterSeconds(response: Response): number | undefined {
  const rawValue = response.headers.get('Retry-After')?.trim();

  if (!rawValue) {
    return undefined;
  }

  const numericValue = Number(rawValue);

  if (Number.isFinite(numericValue) && numericValue >= 0) {
    return Math.max(1, Math.ceil(numericValue));
  }

  const retryAt = Date.parse(rawValue);

  if (!Number.isFinite(retryAt)) {
    return undefined;
  }

  return Math.max(1, Math.ceil((retryAt - Date.now()) / 1000));
}

function formatRetryAfter(seconds: number): string {
  if (seconds >= 60) {
    const minutes = Math.ceil(seconds / 60);
    return `${minutes} minute${minutes === 1 ? '' : 's'}`;
  }

  return `${seconds} second${seconds === 1 ? '' : 's'}`;
}

function rateLimitedResponse(response: Response): Response {
  const retryAfterSeconds = getRetryAfterSeconds(response);
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });

  if (retryAfterSeconds) {
    headers.set('Retry-After', String(retryAfterSeconds));
  }

  return new Response(
    JSON.stringify({
      error: 'rate_limited',
      message: retryAfterSeconds
        ? `Reddit asked the gateway to wait ${formatRetryAfter(retryAfterSeconds)} before trying again.`
        : 'Reddit is rate-limiting requests. Please try again shortly.',
      retryAfterSeconds,
      retryable: true,
    }),
    {
      status: 429,
      headers,
    },
  );
}

// The structured 502 for an upstream that never answered — and also the
// single-flight safety net: an unexpected throw inside the stored journey
// resolves to this Response instead of rejecting into every joined waiter.
function upstreamUnavailableResponse(): Response {
  return new Response(
    JSON.stringify({
      error: 'upstream_unavailable',
      message: 'No Reddit source responded in time. Please try again.',
      retryable: true,
    }),
    {
      status: 502,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    },
  );
}

function isJsonContentType(contentType: string | null): boolean {
  const normalized = (contentType ?? '').toLowerCase();
  return normalized.includes('application/json') || normalized.includes('+json');
}

function isUsableRedditPayload(payload: unknown, upstreamPath: string): boolean {
  if (!isCompatibleRedditPayload(payload, upstreamPath)) {
    return false;
  }

  if (isPublicDiscoveryPath(upstreamPath)) {
    return true;
  }

  const children = isCommentThreadPath(upstreamPath)
    ? Array.isArray(payload)
      ? listingChildren(payload[0])
      : []
    : listingChildren(payload);

  if (isCommentThreadPath(upstreamPath)) {
    return children.some((child) => child.data ? hasRenderablePostData(child.data) : false);
  }

  return children.length === 0 || hasRenderablePostPayload(payload, upstreamPath);
}

async function hasUsableRedditJsonResponse(response: Response, upstreamPath: string): Promise<boolean> {
  if (!response.ok || !isJsonContentType(response.headers.get('content-type'))) {
    return false;
  }

  try {
    return isUsableRedditPayload(await response.clone().json(), upstreamPath);
  } catch {
    return false;
  }
}

async function isBlockedHtmlResponse(response: Response): Promise<boolean> {
  const contentType = response.headers.get('content-type');

  if (isJsonContentType(contentType) || (response.status !== 403 && response.status !== 429)) {
    return false;
  }

  const normalized = (await response.clone().text()).toLowerCase();
  return normalized.includes("you've been blocked by network security") || normalized.includes('blocked by network security');
}

async function fetchViaAllOrigins(
  upstreamPath: string,
  env: RedditProxyEnv | undefined,
  options: RedditProxyOptions,
  signal?: AbortSignal,
): Promise<Response> {
  const redditUrl = `https://www.reddit.com${upstreamPath}`;
  const mirrorUrl = `https://api.allorigins.win/raw?url=${encodeURIComponent(redditUrl)}`;

  return fetchWithTimeout(
    mirrorUrl,
    {
      headers: {
        Accept: 'application/json',
        'User-Agent': getProxyUserAgent(env, options),
      },
    },
    2000,
    signal,
  );
}

function getProxyUserAgent(env: RedditProxyEnv | undefined, options: RedditProxyOptions): string {
  return envValue(env, 'REDDIT_PROXY_USER_AGENT') || options.userAgentFallback || REDDIT_PROXY_USER_AGENT;
}

function publicInstanceFallbackEnabled(env: RedditProxyEnv | undefined): boolean {
  const explicit = env?.ENABLE_PUBLIC_INSTANCE_FALLBACK?.trim().toLowerCase();

  if (explicit === 'true') {
    return true;
  }

  if (explicit === 'false') {
    return false;
  }

  // Without OAuth, Reddit's own HTML/JSON endpoints are the first degraded
  // path, but a small vetted public-instance list can keep the reader usable
  // when Reddit blocks the gateway IP. Operators can still opt out explicitly.
  return getOfficialOAuthMode(env) === 'none';
}

function publicInstanceDiscoveryEnabled(env: RedditProxyEnv | undefined): boolean {
  return env?.ENABLE_PUBLIC_INSTANCE_DISCOVERY?.toLowerCase() === 'true';
}

function mirrorFallbackEnabled(env: RedditProxyEnv | undefined, options: RedditProxyOptions): boolean {
  return options.enableMirrorFallback === true || env?.ENABLE_MIRROR_FALLBACK?.toLowerCase() === 'true';
}

function legacyScrapeFallbackEnabled(env: RedditProxyEnv | undefined): boolean {
  // An explicit operator choice wins in either direction.
  const explicit = env?.ENABLE_LEGACY_SCRAPE_FALLBACK?.trim().toLowerCase();

  if (explicit === 'true') {
    return true;
  }

  if (explicit === 'false') {
    return false;
  }

  if (env?.REDDIT_DISABLE_SCRAPE_FALLBACK?.toLowerCase() === 'true') {
    return false;
  }

  // Without OAuth credentials the gateway has no working official source, so
  // an out-of-the-box deployment would be a brick. Auto-enable the bounded
  // old.reddit/RSS scrape path in that case; operators with OAuth keep the
  // clean official-only path.
  return getOfficialOAuthMode(env) === 'none';
}

let lastRedditOwnedRequestAt = 0;
let redditOwnedRequestChain: Promise<void> = Promise.resolve();
let dynamicMinSpacingMs = REDDIT_OWNED_REQUEST_SPACING_MS;

function updateRateLimitPacing(headers: Headers): void {
  const remainingRaw = headers.get('X-Ratelimit-Remaining')?.trim();
  const resetRaw = headers.get('X-Ratelimit-Reset')?.trim();

  if (!remainingRaw || !resetRaw) {
    return;
  }

  const remaining = Number(remainingRaw);
  const resetSec = Number(resetRaw);

  if (!Number.isFinite(remaining) || !Number.isFinite(resetSec) || resetSec <= 0) {
    return;
  }

  if (remaining <= 15) {
    const targetMs = Math.ceil((resetSec * 1000) / Math.max(remaining, 1));
    dynamicMinSpacingMs = Math.min(Math.max(targetMs, REDDIT_OWNED_REQUEST_SPACING_MS), 5000);
  } else {
    dynamicMinSpacingMs = REDDIT_OWNED_REQUEST_SPACING_MS;
  }
}

function isRedditOwnedUrl(url: string): boolean {
  try {
    const hostname = new URL(url).hostname.toLowerCase();
    return REDDIT_OWNED_HOST_SUFFIXES.some(
      (suffix) => hostname === suffix || hostname.endsWith(`.${suffix}`),
    );
  } catch {
    return false;
  }
}

// Reddit's edge escalates bursts of requests from one IP into a temporary
// block. Serialize ALL requests to Reddit-owned hosts through one queue with
// a minimum spacing so concurrent flows (search fans out into three calls,
// staggered retries race two bases) cannot form a burst.
async function paceRedditOwnedRequest(url: string, signal?: AbortSignal): Promise<void> {
  if (!isRedditOwnedUrl(url) || signal?.aborted) {
    return;
  }

  const run = async () => {
    if (signal?.aborted) {
      return;
    }

    const wait = dynamicMinSpacingMs - (Date.now() - lastRedditOwnedRequestAt);

    if (wait > 0) {
      await new Promise((resolve) => globalThis.setTimeout(resolve, wait));
    }

    if (!signal?.aborted) {
      lastRedditOwnedRequestAt = Date.now();
    }
  };

  redditOwnedRequestChain = redditOwnedRequestChain.then(run, run);
  await redditOwnedRequestChain;
}

// Once Reddit's edge blocks this IP, every further scrape attempt extends the
// block. Open the circuit for a cooldown window and answer scrape requests
// with a structured block response without touching Reddit at all.
const REDDIT_OWNED_BLOCK_COOLDOWN_MS = 90 * 1000;
let redditOwnedBlockedUntil = 0;

function markRedditOwnedBlock(): void {
  redditOwnedBlockedUntil = Date.now() + REDDIT_OWNED_BLOCK_COOLDOWN_MS;
}

function isRedditOwnedCoolingDown(): boolean {
  return redditOwnedBlockedUntil > Date.now();
}

// old.reddit HTML has a separate WAF/anti-bot gate. It can reject datacenter
// IPs while the RSS endpoint still responds, so remember the HTML block
// without poisoning RSS or the non-Reddit fallbacks.
const REDDIT_HTML_BLOCK_COOLDOWN_MS = 90 * 1000;
let redditHtmlBlockedUntil = 0;

function markRedditHtmlBlock(): void {
  redditHtmlBlockedUntil = Date.now() + REDDIT_HTML_BLOCK_COOLDOWN_MS;
}

function isRedditHtmlCoolingDown(): boolean {
  return redditHtmlBlockedUntil > Date.now();
}

function redditOwnedBlockedResponse(): Response {
  return new Response(
    JSON.stringify({
      error: 'blocked',
      message: 'The available Reddit source rejected this request. Please try again in a moment.',
    }),
    {
      status: 403,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'public, max-age=15, s-maxage=30',
      },
    },
  );
}

function normalizeInstanceBase(base: string): string {
  return base.trim().replace(/\/+$/g, '');
}

function getPublicInstanceHealthKey(base: string): string {
  return normalizeInstanceBase(base).toLowerCase();
}

function isPublicInstanceCoolingDown(base: string, now = Date.now()): boolean {
  const health = publicInstanceHealth.get(getPublicInstanceHealthKey(base));
  return Boolean(health && health.retryAfter > now);
}

function markPublicInstanceSuccess(base: string): void {
  publicInstanceHealth.delete(getPublicInstanceHealthKey(base));
}

function markPublicInstanceFailure(base: string, now = Date.now()): void {
  const key = getPublicInstanceHealthKey(base);
  const previous = publicInstanceHealth.get(key);
  const failureCount = Math.min((previous?.failureCount ?? 0) + 1, 6);
  const cooldown = Math.min(
    PUBLIC_INSTANCE_FAILURE_BASE_COOLDOWN_MS * 2 ** (failureCount - 1),
    PUBLIC_INSTANCE_FAILURE_MAX_COOLDOWN_MS,
  );

  publicInstanceHealth.set(key, {
    failureCount,
    retryAfter: now + cooldown,
  });
}

function getPublicInstanceFailureCount(base: string): number {
  return publicInstanceHealth.get(getPublicInstanceHealthKey(base))?.failureCount ?? 0;
}

// Lower rank is tried first. Redlib/Libreddit serve full-fidelity HTML (media, comments, real
// scores), so they lead; teddit is JSON-only and frequently down; troddit is heavy; eddrit is
// skipped entirely in fetchFromPublicInstance and only ranks last as a defensive default.
function rankPublicInstance(base: string): number {
  if (isEddritInstance(base)) {
    return 3;
  }

  if (isTrodditInstance(base)) {
    return 2;
  }

  if (isTedditInstance(base)) {
    return 1;
  }

  return 0;
}

function getPublicInstanceCandidates(urls: string[]): { candidates: string[]; skipped: string[] } {
  const skipped: string[] = [];
  const candidates: Array<{ url: string; index: number }> = [];
  const now = Date.now();

  urls.forEach((url, index) => {
    if (isPublicInstanceCoolingDown(url, now)) {
      skipped.push(url);
    } else {
      candidates.push({ url, index });
    }
  });

  // Stable sort: Redlib-capable instances first, then those with fewer recent failures, then
  // the original list order so configured/static preferences are preserved within a tier.
  candidates.sort((a, b) => {
    const rankDiff = rankPublicInstance(a.url) - rankPublicInstance(b.url);

    if (rankDiff !== 0) {
      return rankDiff;
    }

    const failureDiff = getPublicInstanceFailureCount(a.url) - getPublicInstanceFailureCount(b.url);

    if (failureDiff !== 0) {
      return failureDiff;
    }

    return a.index - b.index;
  });

  const ordered = candidates.map((entry) => entry.url);

  return {
    candidates: ordered.length > 0 ? ordered : urls,
    skipped: ordered.length > 0 ? skipped : [],
  };
}

function formatInstanceHeader(values: string[]): string {
  const visible = values.slice(0, 12);
  const suffix = values.length > visible.length ? `, +${values.length - visible.length} more` : '';
  return `${visible.join(', ')}${suffix}`;
}

function addInstanceUrl(urls: string[], seen: Set<string>, value: unknown): void {
  if (typeof value !== 'string') {
    return;
  }

  const normalized = normalizeInstanceBase(value);

  if (!normalized.startsWith('https://') || seen.has(normalized)) {
    return;
  }

  seen.add(normalized);
  urls.push(normalized);
}

function collectHttpsUrls(value: unknown, urls: string[], seen: Set<string>): void {
  if (typeof value === 'string') {
    addInstanceUrl(urls, seen, value);
    return;
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      collectHttpsUrls(item, urls, seen);
    }
    return;
  }

  if (!value || typeof value !== 'object') {
    return;
  }

  for (const item of Object.values(value)) {
    collectHttpsUrls(item, urls, seen);
  }
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number, signal?: AbortSignal): Promise<Response> {
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  if (signal?.aborted) controller.abort();
  else signal?.addEventListener('abort', onAbort, { once: true });
  const timeoutId = globalThis.setTimeout(() => controller.abort(), timeoutMs);

  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
    });
  } finally {
    globalThis.clearTimeout(timeoutId);
    signal?.removeEventListener('abort', onAbort);
  }
}

function isTedditInstance(base: string): boolean {
  try {
    return new URL(base).hostname.toLowerCase().includes('teddit');
  } catch {
    return false;
  }
}

function isTrodditInstance(base: string): boolean {
  try {
    return new URL(base).hostname.toLowerCase().includes('troddit');
  } catch {
    return false;
  }
}

function supportsRedlibDetailHtml(base: string): boolean {
  return !isTedditInstance(base) && !isTrodditInstance(base) && !isEddritInstance(base);
}

function appendTedditApiParams(path: string, sourceParams: URLSearchParams): string {
  const params = new URLSearchParams();
  params.set('api', '');
  params.set('type', 'json');
  params.set('target', 'reddit');

  for (const [key, value] of sourceParams) {
    if (!params.has(key) && key !== 'raw_json') {
      params.append(key, value);
    }
  }

  return `${path}?${params.toString()}`;
}

function buildTedditPath(upstreamPath: string): string | null {
  const [rawPath, rawQuery = ''] = upstreamPath.split('?');
  const sourceParams = new URLSearchParams(rawQuery);
  const path = rawPath.replace(/\.json$/i, '');
  const subredditMatch = path.match(/^\/r\/([^/]+)\/([^/]+)$/i);
  const userMatch = path.match(/^\/user\/([^/]+)\/submitted$/i);

  if (subredditMatch) {
    return appendTedditApiParams(`/r/${subredditMatch[1]}/${subredditMatch[2]}`, sourceParams);
  }

  if (userMatch) {
    return appendTedditApiParams(`/u/${userMatch[1]}/submitted`, sourceParams);
  }

  return null;
}

function buildRssPath(upstreamPath: string): string | null {
  const [rawPath, rawQuery = ''] = upstreamPath.split('?');
  const path = rawPath.replace(/\.json$/i, '');
  const rssParams = new URLSearchParams(rawQuery);
  rssParams.delete('raw_json');
  const commentThreadMatch = path.match(/^\/r\/([^/]+)\/comments\/([^/]+)(?:\/.*)?$/i);
  const subredditSearchMatch = path.match(/^\/r\/([^/]+)\/search$/i);
  const subredditMatch = path.match(/^\/r\/([^/]+)(?:\/(hot|new|rising|top))?$/i);
  const userMatch = path.match(/^\/user\/([^/]+)\/submitted$/i);
  const isListingPath = Boolean(subredditSearchMatch || subredditMatch || userMatch || path === '/search');

  if (isListingPath) {
    const requestedLimit = Number(rssParams.get('limit') ?? 25);
    const fallbackLimit = Number.isFinite(requestedLimit)
      ? Math.min(Math.max(Math.floor(requestedLimit) * 4, 50), 100)
      : 50;

    rssParams.set('limit', String(fallbackLimit));
    rssParams.delete('after');
    rssParams.delete('before');
    rssParams.delete('count');
  }

  const query = rssParams.toString();
  const withQuery = (rssPath: string) => `${rssPath}${query ? `?${query}` : ''}`;

  if (commentThreadMatch) {
    return withQuery(`/r/${commentThreadMatch[1]}/comments/${commentThreadMatch[2]}.rss`);
  }

  if (subredditSearchMatch) {
    return withQuery(`/r/${subredditSearchMatch[1]}/search.rss`);
  }

  if (subredditMatch) {
    const sort = subredditMatch[2];
    return withQuery(sort && sort !== 'hot' ? `/r/${subredditMatch[1]}/${sort}.rss` : `/r/${subredditMatch[1]}.rss`);
  }

  if (userMatch) {
    return withQuery(`/user/${userMatch[1]}/submitted.rss`);
  }

  if (path === '/search') {
    return withQuery('/search.rss');
  }

  return null;
}

function buildPublicHtmlPath(upstreamPath: string): string | null {
  const [rawPath, rawQuery = ''] = upstreamPath.split('?');
  const path = rawPath.replace(/\.json$/i, '');
  const params = new URLSearchParams(rawQuery);
  const subredditSearchMatch = path.match(/^\/r\/([^/]+)\/search$/i);
  const subredditMatch = path.match(/^\/r\/([^/]+)(?:\/(hot|new|rising|top))?$/i);
  const userMatch = path.match(/^\/user\/([^/]+)\/submitted$/i);
  const isListingPath = Boolean(subredditSearchMatch || subredditMatch || userMatch || path === '/search');
  // Discovery endpoints (subreddit/user search and name typeahead) map onto
  // old.reddit's dedicated search pages, which still work unauthenticated.
  const discoveryPath =
    path === '/subreddits/search' || path === '/api/search_reddit_names'
      ? '/subreddits/search'
      : path === '/users/search'
        ? '/users/search'
        : null;

  if (isListingPath) {
    const requestedLimit = Number(params.get('limit') ?? 25);
    const fallbackLimit = Number.isFinite(requestedLimit)
      ? Math.min(Math.max(Math.floor(requestedLimit) * 4, 50), 100)
      : 50;

    params.set('limit', String(fallbackLimit));
  }

  params.delete('raw_json');
  const commentThreadMatch = path.match(/^\/r\/([^/]+)\/comments\/([^/]+)(?:\/.*)?$/i);

  if (commentThreadMatch) {
    params.delete('limit');
    params.delete('after');
    params.delete('before');
    params.delete('count');
  }

  const query = params.toString();
  const withQuery = (htmlPath: string) => `${htmlPath}${query ? `?${query}` : ''}`;

  if (commentThreadMatch) {
    return withQuery(`/r/${commentThreadMatch[1]}/comments/${commentThreadMatch[2]}`);
  }

  if (subredditSearchMatch) {
    return withQuery(`/r/${subredditSearchMatch[1]}/search`);
  }

  if (subredditMatch) {
    const sort = subredditMatch[2];
    return withQuery(sort && sort !== 'hot' ? `/r/${subredditMatch[1]}/${sort}` : `/r/${subredditMatch[1]}`);
  }

  if (userMatch) {
    return withQuery(`/u/${userMatch[1]}`);
  }

  if (path === '/search') {
    return withQuery('/search');
  }

  if (discoveryPath) {
    // Strip Reddit-API-only params the HTML pages do not understand and keep
    // the query that drives the search.
    const discoveryParams = new URLSearchParams();
    const searchQuery = params.get('q') ?? params.get('query') ?? '';
    if (searchQuery) {
      discoveryParams.set('q', searchQuery);
    }
    if (params.get('limit')) {
      discoveryParams.set('limit', params.get('limit') ?? '');
    }
    const discoveryQuery = discoveryParams.toString();
    return discoveryQuery ? `${discoveryPath}?${discoveryQuery}` : discoveryPath;
  }

  return null;
}

function getPublicSearchParams(upstreamPath: string): URLSearchParams | null {
  const [, rawQuery = ''] = upstreamPath.split('?');
  const sourceParams = new URLSearchParams(rawQuery);
  const query = (sourceParams.get('q') ?? sourceParams.get('query') ?? '').trim();

  if (query.length < 2) {
    return null;
  }

  const params = new URLSearchParams();
  params.set('q', query);
  params.set('sort', sourceParams.get('sort') ?? 'relevance');
  params.set('type', sourceParams.get('type') ?? 'link');

  for (const key of ['t', 'limit', 'include_over_18']) {
    const value = sourceParams.get(key);

    if (value) {
      params.set(key, value);
    }
  }

  return params;
}

function getDiscoverySearchType(upstreamPath: string): string {
  const normalizedPath = upstreamPath.split('?')[0] || '/';

  if (normalizedPath === '/subreddits/search.json' || normalizedPath === '/api/search_reddit_names.json') {
    return 'sr';
  }

  if (normalizedPath === '/users/search.json') {
    return 'user';
  }

  return 'link';
}

function isPublicDiscoveryPath(upstreamPath: string): boolean {
  const normalizedPath = upstreamPath.split('?')[0] || '/';

  return (
    normalizedPath === '/api/search_reddit_names.json' ||
    normalizedPath === '/subreddits/search.json' ||
    normalizedPath === '/users/search.json'
  );
}

function buildPublicDiscoveryPath(base: string, upstreamPath: string): string | null {
  const params = getPublicSearchParams(upstreamPath);

  if (!params) {
    return null;
  }

  params.set('type', getDiscoverySearchType(upstreamPath));

  if (isTedditInstance(base)) {
    return appendTedditApiParams('/search', params);
  }

  return `/search?${params.toString()}`;
}

function addPublicInstanceRequest(
  requests: PublicInstanceRequest[],
  seen: Set<string>,
  method: PublicInstanceRequest['method'],
  path: string | null,
): void {
  if (!path) {
    return;
  }

  const key = `${method}:${path}`;

  if (seen.has(key)) {
    return;
  }

  seen.add(key);
  requests.push({ method, path });
}

function buildPublicInstanceRequests(base: string, upstreamPath: string): PublicInstanceRequest[] {
  const requests: PublicInstanceRequest[] = [];
  const seen = new Set<string>();

  if (isPublicDiscoveryPath(upstreamPath)) {
    addPublicInstanceRequest(requests, seen, isTedditInstance(base) ? 'json' : 'html', buildPublicDiscoveryPath(base, upstreamPath));
    addPublicInstanceRequest(requests, seen, 'rss', buildRssPath(upstreamPath));
    return requests;
  }

  if (isTedditInstance(base)) {
    addPublicInstanceRequest(requests, seen, 'json', buildTedditPath(upstreamPath));
  }

  // HTML first: Redlib renders full-quality media (video/image/gallery/comments) in HTML.
  // RSS is a text-only last resort (Redlib RSS has no media), skipped for Troddit.
  addPublicInstanceRequest(requests, seen, 'html', buildPublicHtmlPath(upstreamPath));

  if (!isTrodditInstance(base)) {
    addPublicInstanceRequest(requests, seen, 'rss', buildRssPath(upstreamPath));
  }

  return requests;
}

function isCommentThreadPath(upstreamPath: string): boolean {
  const normalizedPath = (upstreamPath.split('?')[0] || '/').replace(/\.json$/i, '');
  return /^\/r\/[^/]+\/comments\/[^/]+(?:\/.*)?$/i.test(normalizedPath);
}

function inferCommentThreadId(upstreamPath: string): string {
  const normalizedPath = (upstreamPath.split('?')[0] || '/').replace(/\.json$/i, '');
  const match = normalizedPath.match(/^\/r\/[^/]+\/comments\/([^/]+)/i);
  return match ? decodeURIComponent(match[1]) : '';
}

function getRequestedListingLimit(upstreamPath: string): number {
  const [, rawQuery = ''] = upstreamPath.split('?');
  const params = new URLSearchParams(rawQuery);
  const parsed = Number(params.get('limit') ?? 25);

  if (!Number.isFinite(parsed) || parsed <= 0) {
    return 25;
  }

  return Math.min(Math.max(Math.floor(parsed), 1), 100);
}

function getSearchQuery(upstreamPath: string): string {
  const [, rawQuery = ''] = upstreamPath.split('?');
  const params = new URLSearchParams(rawQuery);

  return (params.get('q') ?? params.get('query') ?? '').trim().toLowerCase();
}

function normalizeCommunityName(value: string): string {
  return value.trim().replace(/^\/?r\//i, '').replace(/^\/+|\/+$/g, '');
}

function normalizeUserName(value: string): string {
  return value.trim().replace(/^\/?(?:u|user)\//i, '').replace(/^\/+|\/+$/g, '');
}

function matchesSearchQuery(value: string, query: string): boolean {
  return !query || value.toLowerCase().includes(query);
}

function listingChildren(payload: unknown): Array<{ kind?: string; data?: Record<string, unknown> }> {
  if (
    typeof payload === 'object' &&
    payload !== null &&
    (payload as { kind?: unknown }).kind === 'Listing' &&
    Array.isArray((payload as { data?: { children?: unknown[] } }).data?.children)
  ) {
    return (payload as { data: { children: Array<{ kind?: string; data?: Record<string, unknown> }> } }).data.children;
  }

  return [];
}

function collectSubredditNamesFromListing(payload: unknown, upstreamPath: string): string[] {
  const query = getSearchQuery(upstreamPath);
  const names: string[] = [];
  const seen = new Set<string>();

  for (const child of listingChildren(payload)) {
    const data = child.data ?? {};
    const rawName =
      typeof data.subreddit === 'string'
        ? data.subreddit
        : typeof data.display_name === 'string'
          ? data.display_name
          : typeof data.permalink === 'string'
            ? inferSubredditFromPermalink(data.permalink, '')
            : '';
    const name = normalizeCommunityName(rawName);
    const key = name.toLowerCase();

    if (!name || seen.has(key) || !matchesSearchQuery(name, query)) {
      continue;
    }

    seen.add(key);
    names.push(name);
  }

  return names;
}

function collectUserNamesFromListing(payload: unknown, upstreamPath: string): string[] {
  const query = getSearchQuery(upstreamPath);
  const names: string[] = [];
  const seen = new Set<string>();

  for (const child of listingChildren(payload)) {
    const data = child.data ?? {};
    const rawName = typeof data.author === 'string' ? data.author : typeof data.name === 'string' ? data.name : '';
    const name = normalizeUserName(rawName);
    const key = name.toLowerCase();

    if (!name || name === '[unknown]' || seen.has(key) || !matchesSearchQuery(name, query)) {
      continue;
    }

    seen.add(key);
    names.push(name);
  }

  return names;
}

function buildSubredditSearchPayload(names: string[]): unknown {
  return {
    kind: 'Listing',
    data: {
      after: null,
      children: names.slice(0, 25).map((name) => ({
        kind: 't5',
        data: {
          display_name: name,
          title: `r/${name}`,
          public_description: '',
          over18: false,
          subscribers: 0,
        },
      })),
    },
  };
}

function buildUserSearchPayload(names: string[]): unknown {
  return {
    kind: 'Listing',
    data: {
      after: null,
      children: names.slice(0, 25).map((name) => ({
        kind: 't2',
        data: {
          name,
          total_karma: 0,
        },
      })),
    },
  };
}

function normalizePublicInstancePayload(payload: unknown, upstreamPath: string): unknown {
  const normalizedPath = upstreamPath.split('?')[0] || '/';

  if (isCommentThreadPath(upstreamPath)) {
    if (isCompatibleRedditPayload(payload, upstreamPath)) {
      return payload;
    }

    const threadId = inferCommentThreadId(upstreamPath);
    const postChild = listingChildren(payload).find((child) => {
      const data = child.data;

      if (!data) {
        return false;
      }

      const id = typeof data.id === 'string' ? data.id : '';
      const name = typeof data.name === 'string' ? data.name : '';
      const permalink = typeof data.permalink === 'string' ? data.permalink : '';

      return id === threadId || name === `t3_${threadId}` || permalink.includes(`/comments/${threadId}`);
    });

    if (!postChild) {
      return null;
    }

    return [
      {
        kind: 'Listing',
        data: {
          after: null,
          before: null,
          children: [postChild],
        },
      },
      {
        kind: 'Listing',
        data: {
          after: null,
          before: null,
          children: [],
        },
      },
    ];
  }

  if (normalizedPath === '/api/search_reddit_names.json') {
    const names = collectSubredditNamesFromListing(payload, upstreamPath);

    if (names.length === 0) {
      return null;
    }

    return {
      names: names.slice(0, 25),
    };
  }

  if (normalizedPath === '/subreddits/search.json') {
    const names = collectSubredditNamesFromListing(payload, upstreamPath);
    return names.length > 0 ? buildSubredditSearchPayload(names) : null;
  }

  if (normalizedPath === '/users/search.json') {
    const names = collectUserNamesFromListing(payload, upstreamPath);
    return names.length > 0 ? buildUserSearchPayload(names) : null;
  }

  if (
    normalizedPath.startsWith('/user/') &&
    typeof payload === 'object' &&
    payload !== null &&
    Array.isArray((payload as { overview?: { data?: { children?: unknown[] } } }).overview?.data?.children)
  ) {
    return (payload as { overview: unknown }).overview;
  }

  return payload;
}

function decodeXmlEntities(value: string): string {
  let decoded = value.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');

  for (let pass = 0; pass < 3; pass += 1) {
    const next = decoded
      .replace(/&amp;/g, '&')
      .replace(/&#x([0-9a-f]+);/gi, (_match, code) => String.fromCodePoint(Number.parseInt(code, 16)))
      .replace(/&#(\d+);/g, (_match, code) => String.fromCodePoint(Number.parseInt(code, 10)))
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&apos;/g, "'");

    if (next === decoded) {
      break;
    }

    decoded = next;
  }

  return decoded;
}

function stripHtml(value: string): string {
  return decodeXmlEntities(value.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function stripHtmlLines(value: string): string[] {
  return decodeXmlEntities(
    value
      .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(?:p|div|li|blockquote|h\d)>/gi, '\n')
      .replace(/<[^>]+>/g, ' '),
  )
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

function htmlToMarkdown(value: string): string {
  const markdown = value
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
    .replace(/<pre\b[^>]*>[\s\S]*?<\/pre>/gi, (block) => `\n\n\`\`\`\n${stripHtml(block)}\n\`\`\`\n\n`)
    .replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_match, content) => `\`${stripHtml(content)}\``)
    .replace(/<a\b[^>]*href=(['"])(.*?)\1[^>]*>([\s\S]*?)<\/a>/gi, (_match, _quote, href, label) => {
      const text = stripHtml(label);
      return text ? `[${text}](${decodeXmlEntities(href)})` : '';
    })
    .replace(/<(?:strong|b)\b[^>]*>([\s\S]*?)<\/(?:strong|b)>/gi, '**$1**')
    .replace(/<(?:em|i)\b[^>]*>([\s\S]*?)<\/(?:em|i)>/gi, '*$1*')
    .replace(/<li\b[^>]*>/gi, '\n- ')
    .replace(/<blockquote\b[^>]*>/gi, '\n> ')
    .replace(/<h([1-6])\b[^>]*>/gi, (_match, level) => `\n${'#'.repeat(Number(level))} `)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|blockquote|h\d|ul|ol)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');

  return decodeXmlEntities(markdown)
    .split(/\r?\n/)
    .map((line) => line.replace(/[ \t]+/g, ' ').trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function readHtmlAttributes(html: string, attribute: 'href' | 'src'): string[] {
  return [...html.matchAll(/<[^>]+>/g)]
    .map((match) => readHtmlAttribute(match[0], attribute))
    .filter(Boolean);
}

function readHtmlAttribute(openTag: string, attribute: string): string {
  const quoted = openTag.match(new RegExp(`\\s${attribute}=(["'])([\\s\\S]*?)\\1`, 'i'));

  if (quoted) {
    return decodeXmlEntities(quoted[2] ?? '').trim();
  }

  const unquoted = openTag.match(new RegExp(`\\s${attribute}=([^\\s>]+)`, 'i'));
  return decodeXmlEntities(unquoted?.[1] ?? '').trim();
}

function readHtmlMetaContent(html: string, key: string): string {
  const normalizedKey = key.toLowerCase();

  for (const match of html.matchAll(/<meta\b[^>]*>/gi)) {
    const tag = match[0];
    const name = (readHtmlAttribute(tag, 'property') || readHtmlAttribute(tag, 'name')).toLowerCase();

    if (name === normalizedKey) {
      return readHtmlAttribute(tag, 'content');
    }
  }

  return '';
}

function hasHtmlClass(openTag: string, className: string): boolean {
  return readHtmlAttribute(openTag, 'class')
    .split(/\s+/)
    .some((value) => value === className);
}

type HtmlTagBlock = {
  openTag: string;
  innerHtml: string;
  innerStart: number;
  innerEnd: number;
  end: number;
};

function findHtmlTagBlockAt(html: string, tagName: string, openTagStart: number): HtmlTagBlock | null {
  const openMatch = html.slice(openTagStart).match(new RegExp(`^<${tagName}\\b[^>]*>`, 'i'));

  if (!openMatch) {
    return null;
  }

  const openTag = openMatch[0];
  const tagPattern = new RegExp(`<\\/?${tagName}\\b[^>]*>`, 'gi');
  let depth = 0;
  tagPattern.lastIndex = openTagStart;

  for (let match = tagPattern.exec(html); match; match = tagPattern.exec(html)) {
    const tag = match[0];

    if (/^<\//.test(tag)) {
      depth -= 1;

      if (depth === 0) {
        const innerStart = openTagStart + openTag.length;
        const innerEnd = match.index;

        return {
          openTag,
          innerHtml: html.slice(innerStart, innerEnd),
          innerStart,
          innerEnd,
          end: match.index + tag.length,
        };
      }
    } else if (!/\/>$/.test(tag)) {
      depth += 1;
    }
  }

  return null;
}

function findFirstHtmlTagBlock(html: string, tagName: string, className: string): HtmlTagBlock | null {
  const tagPattern = new RegExp(`<${tagName}\\b[^>]*>`, 'gi');

  for (let match = tagPattern.exec(html); match; match = tagPattern.exec(html)) {
    if (!hasHtmlClass(match[0], className)) {
      continue;
    }

    return findHtmlTagBlockAt(html, tagName, match.index);
  }

  return null;
}

function normalizeUrlCandidate(value: string, baseUrl: string): string {
  const candidate = decodeXmlEntities(value).trim();

  if (!candidate || /^(?:#|javascript:|mailto:)/i.test(candidate)) {
    return '';
  }

  try {
    const url = new URL(candidate, baseUrl);

    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return '';
    }

    return url.toString();
  } catch {
    return '';
  }
}

function getUrlHostname(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function hostMatches(hostname: string, expectedHost: string): boolean {
  const normalizedHostname = hostname.trim().toLowerCase().replace(/\.$/, '');
  const normalizedExpectedHost = expectedHost.trim().toLowerCase().replace(/\.$/, '');

  return (
    Boolean(normalizedHostname && normalizedExpectedHost) &&
    (normalizedHostname === normalizedExpectedHost || normalizedHostname.endsWith(`.${normalizedExpectedHost}`))
  );
}

function normalizePathname(pathname: string): string {
  return pathname.replace(/^\/+/, '/') || '/';
}

function isRedditMediaHost(hostname: string): boolean {
  return (
    hostname === 'i.redd.it' ||
    hostname === 'preview.redd.it' ||
    hostname === 'v.redd.it' ||
    hostMatches(hostname, 'redd.it') ||
    hostMatches(hostname, 'redditmedia.com') ||
    hostMatches(hostname, 'reddit.com')
  );
}

function getUrlPathname(url: string): string {
  try {
    return normalizePathname(new URL(url).pathname).toLowerCase();
  } catch {
    return normalizePathname(url).toLowerCase();
  }
}

function isLikelyImageUrl(url: string): boolean {
  const pathname = getUrlPathname(url);
  return /\.(?:png|jpe?g|webp|gif|avif)$/i.test(pathname);
}

function isLikelyVideoUrl(url: string): boolean {
  const pathname = getUrlPathname(url);
  return /\.(?:mp4|webm|mov|m4v|m3u8)$/i.test(pathname) || pathname.endsWith('.gifv');
}

function getVRedditVideoId(url: string): string {
  try {
    const parsed = new URL(url);
    const hostname = parsed.hostname.toLowerCase();

    if (hostname === 'v.redd.it') {
      return parsed.pathname.split('/').filter(Boolean)[0] ?? '';
    }

    if (hostMatches(hostname, 'reddit.com')) {
      return parsed.pathname.match(/^\/video\/([^/?#]+)/i)?.[1] ?? '';
    }
  } catch {
    const directMatch = url.match(/https?:\/\/v\.redd\.it\/([^/?#]+)/i)?.[1] ?? '';

    if (directMatch) {
      return directMatch;
    }

    return url.match(/https?:\/\/(?:[^./?#]+\.)*reddit\.com\/video\/([^/?#]+)/i)?.[1] ?? '';
  }

  return '';
}

function isKnownHostedVideoUrl(url: string): boolean {
  return Boolean(getVRedditVideoId(url)) || isLikelyVideoUrl(url);
}

function isRedditNavigationUrl(url: string): boolean {
  const hostname = getUrlHostname(url);

  if (!hostMatches(hostname, 'reddit.com') && !hostMatches(hostname, 'redd.it')) {
    return false;
  }

  const pathname = getUrlPathname(url);
  return (
    pathname === '/' ||
    pathname.startsWith('/r/') ||
    pathname.startsWith('/user/') ||
    pathname.startsWith('/u/') ||
    pathname.startsWith('/search')
  );
}

function isSourceNavigationUrl(url: string, sourceBase: string): boolean {
  const sourceHost = getUrlHostname(sourceBase);
  const hostname = getUrlHostname(url);

  if (sourceHost && hostname === sourceHost) {
    const pathname = getUrlPathname(url);

    return (
      pathname === '/' ||
      pathname.startsWith('/r/') ||
      pathname.startsWith('/user/') ||
      pathname.startsWith('/u/') ||
      pathname.startsWith('/search')
    );
  }

  return isRedditNavigationUrl(url);
}

function firstDistinctUrl(values: string[], baseUrl: string): string[] {
  const urls: string[] = [];
  const seen = new Set<string>();

  for (const value of values) {
    const url = normalizeUrlCandidate(value, baseUrl);
    const key = url.toLowerCase();

    if (!url || seen.has(key)) {
      continue;
    }

    seen.add(key);
    urls.push(url);
  }

  return urls;
}

function buildYouTubeEmbed(url: string): string | null {
  try {
    const parsed = new URL(url);
    const hostname = parsed.hostname.toLowerCase();
    let id = '';

    if (hostMatches(hostname, 'youtu.be')) {
      id = parsed.pathname.split('/').filter(Boolean)[0] ?? '';
    } else if (hostMatches(hostname, 'youtube.com') || hostMatches(hostname, 'youtube-nocookie.com')) {
      id =
        parsed.searchParams.get('v') ??
        parsed.pathname.match(/\/(?:embed|shorts|live)\/([^/?]+)/i)?.[1] ??
        '';
    }

    return id ? `https://www.youtube.com/embed/${encodeURIComponent(id)}` : null;
  } catch {
    return null;
  }
}

function buildVimeoEmbed(url: string): string | null {
  try {
    const parsed = new URL(url);

    if (!hostMatches(parsed.hostname, 'vimeo.com')) {
      return null;
    }

    const id = parsed.pathname.match(/\/(\d+)/)?.[1] ?? '';
    return id ? `https://player.vimeo.com/video/${id}` : null;
  } catch {
    return null;
  }
}

function buildRedgifsEmbed(url: string): string | null {
  try {
    const parsed = new URL(url);

    if (!hostMatches(parsed.hostname, 'redgifs.com')) {
      return null;
    }

    const pathParts = parsed.pathname.split('/').filter(Boolean);
    const id =
      parsed.pathname.match(/\/(?:watch|ifr|gifs\/detail)\/([^/?#]+)/i)?.[1] ??
      (pathParts.length === 1 ? pathParts[0] : '');

    return id ? `https://www.redgifs.com/ifr/${encodeURIComponent(id)}` : null;
  } catch {
    return null;
  }
}

function buildTikTokEmbed(url: string): string | null {
  try {
    const parsed = new URL(url);

    if (!hostMatches(parsed.hostname, 'tiktok.com')) {
      return null;
    }

    const id =
      parsed.pathname.match(/\/(?:@[^/]+\/video|v)\/(\d+)/i)?.[1] ??
      parsed.pathname.match(/\/embed\/v2\/(\d+)/i)?.[1] ??
      '';

    return id ? `https://www.tiktok.com/embed/v2/${id}` : null;
  } catch {
    return null;
  }
}

function buildInstagramEmbed(url: string): string | null {
  try {
    const parsed = new URL(url);
    const hostname = parsed.hostname.toLowerCase();

    if (!hostMatches(hostname, 'instagram.com') && !hostMatches(hostname, 'instagr.am')) {
      return null;
    }

    const match = parsed.pathname.match(/\/(p|reel|tv)\/([^/?#]+)/i);

    if (!match?.[1] || !match[2]) {
      return null;
    }

    return `https://www.instagram.com/${match[1].toLowerCase()}/${match[2]}/embed/captioned/`;
  } catch {
    return null;
  }
}

function buildTwitterEmbed(url: string): string | null {
  try {
    const parsed = new URL(url);
    const hostname = parsed.hostname.toLowerCase();

    if (!hostMatches(hostname, 'twitter.com') && !hostMatches(hostname, 'x.com')) {
      return null;
    }

    const id = parsed.pathname.match(/\/status\/(\d+)/i)?.[1] ?? '';
    return id ? `https://platform.twitter.com/embed/Tweet.html?id=${id}&dnt=true` : null;
  } catch {
    return null;
  }
}

function buildStreamableEmbed(url: string): string | null {
  try {
    const parsed = new URL(url);

    if (!hostMatches(parsed.hostname, 'streamable.com')) {
      return null;
    }

    const id = parsed.pathname.split('/').filter(Boolean).at(-1) ?? '';
    return id ? `https://streamable.com/e/${encodeURIComponent(id)}` : null;
  } catch {
    return null;
  }
}

function buildDailymotionEmbed(url: string): string | null {
  try {
    const parsed = new URL(url);
    const hostname = parsed.hostname.toLowerCase();
    let id = '';

    if (hostMatches(hostname, 'dai.ly')) {
      id = parsed.pathname.split('/').filter(Boolean)[0] ?? '';
    } else if (hostMatches(hostname, 'dailymotion.com')) {
      id = parsed.pathname.match(/\/(?:video|embed\/video)\/([^/?#]+)/i)?.[1] ?? '';
    }

    return id ? `https://www.dailymotion.com/embed/video/${id}` : null;
  } catch {
    return null;
  }
}

function buildSpotifyEmbed(url: string): string | null {
  try {
    const parsed = new URL(url);

    if (!hostMatches(parsed.hostname, 'spotify.com')) {
      return null;
    }

    const segments = parsed.pathname.split('/').filter(Boolean);

    if (segments.length < 2) {
      return null;
    }

    const embedSegments = segments[0] === 'embed' ? segments : ['embed', ...segments];
    return `https://open.spotify.com/${embedSegments.join('/')}`;
  } catch {
    return null;
  }
}

function buildSoundCloudEmbed(url: string): string | null {
  try {
    const parsed = new URL(url);
    const hostname = parsed.hostname.toLowerCase();

    if (!hostMatches(hostname, 'soundcloud.com') && !hostMatches(hostname, 'sndcdn.com')) {
      return null;
    }

    return `https://w.soundcloud.com/player/?url=${encodeURIComponent(parsed.toString())}`;
  } catch {
    return null;
  }
}

function buildLoomEmbed(url: string): string | null {
  try {
    const parsed = new URL(url);

    if (!hostMatches(parsed.hostname, 'loom.com')) {
      return null;
    }

    const match = parsed.pathname.match(/\/(?:share|embed)\/([^/?#]+)/i);
    return match?.[1] ? `https://www.loom.com/embed/${match[1]}` : null;
  } catch {
    return null;
  }
}

function buildImgurEmbed(url: string): string | null {
  try {
    const parsed = new URL(url);

    if (!hostMatches(parsed.hostname, 'imgur.com')) {
      return null;
    }

    const id = parsed.pathname.match(/\/(?:gallery\/|a\/)?([^/?#.]+)/i)?.[1] ?? '';
    return id ? `https://imgur.com/${id}/embed?pub=true` : null;
  } catch {
    return null;
  }
}

function buildGfycatEmbed(url: string): string | null {
  try {
    const parsed = new URL(url);

    if (!hostMatches(parsed.hostname, 'gfycat.com')) {
      return null;
    }

    const id = parsed.pathname.split('/').filter(Boolean)[0] ?? '';
    return id ? `https://gfycat.com/ifr/${encodeURIComponent(id)}` : null;
  } catch {
    return null;
  }
}

function inferProviderName(url: string): string {
  const hostname = getUrlHostname(url);

  if (!hostname) {
    return 'External';
  }

  if (
    hostMatches(hostname, 'youtube.com') ||
    hostMatches(hostname, 'youtube-nocookie.com') ||
    hostMatches(hostname, 'youtu.be')
  ) {
    return 'YouTube';
  }

  if (hostMatches(hostname, 'vimeo.com')) {
    return 'Vimeo';
  }

  if (hostMatches(hostname, 'redgifs.com')) {
    return 'Redgifs';
  }

  if (hostMatches(hostname, 'tiktok.com')) {
    return 'TikTok';
  }

  if (hostMatches(hostname, 'instagram.com') || hostMatches(hostname, 'instagr.am')) {
    return 'Instagram';
  }

  if (hostMatches(hostname, 'twitter.com') || hostMatches(hostname, 'x.com')) {
    return 'X';
  }

  if (hostMatches(hostname, 'streamable.com')) {
    return 'Streamable';
  }

  if (hostMatches(hostname, 'dailymotion.com') || hostMatches(hostname, 'dai.ly')) {
    return 'Dailymotion';
  }

  if (hostMatches(hostname, 'spotify.com')) {
    return 'Spotify';
  }

  if (hostMatches(hostname, 'soundcloud.com') || hostMatches(hostname, 'sndcdn.com')) {
    return 'SoundCloud';
  }

  if (hostMatches(hostname, 'loom.com')) {
    return 'Loom';
  }

  if (hostMatches(hostname, 'imgur.com')) {
    return 'Imgur';
  }

  if (hostMatches(hostname, 'gfycat.com')) {
    return 'Gfycat';
  }

  const stripped = hostname.replace(/^www\./, '');
  const first = stripped.split('.')[0] ?? '';
  return first ? `${first.charAt(0).toUpperCase()}${first.slice(1)}` : 'External';
}

function findIframeEmbedUrl(html: string, baseUrl: string): string {
  const iframeTag = html.match(/<iframe\b[^>]*>/i)?.[0] ?? '';
  return iframeTag ? normalizeUrlCandidate(readHtmlAttribute(iframeTag, 'src'), baseUrl) : '';
}

function buildKnownEmbed(url: string): { provider: string; embedUrl: string } | null {
  const builders = [
    ['YouTube', buildYouTubeEmbed],
    ['Vimeo', buildVimeoEmbed],
    ['Redgifs', buildRedgifsEmbed],
    ['TikTok', buildTikTokEmbed],
    ['Instagram', buildInstagramEmbed],
    ['X', buildTwitterEmbed],
    ['Streamable', buildStreamableEmbed],
    ['Dailymotion', buildDailymotionEmbed],
    ['Spotify', buildSpotifyEmbed],
    ['SoundCloud', buildSoundCloudEmbed],
    ['Loom', buildLoomEmbed],
    ['Imgur', buildImgurEmbed],
    ['Gfycat', buildGfycatEmbed],
  ] as const;

  for (const [provider, build] of builders) {
    const embedUrl = build(url);

    if (embedUrl) {
      return { provider, embedUrl };
    }
  }

  return null;
}

function cleanRssSelfText(content: string, title: string, mediaUrl: string): string {
  const titleKey = title.trim().toLowerCase();
  const mediaKey = mediaUrl.trim().toLowerCase();
  const lines = stripHtmlLines(content).map(stripRssSubmissionBoilerplate).filter((line) => {
    const key = line.toLowerCase();

    if (!key || key === titleKey || key === mediaKey) {
      return false;
    }

    if (
      /^submitted\b/i.test(line) ||
      /^by\s+\/?u\//i.test(line) ||
      /^to\s+\/?r\//i.test(line) ||
      (/(?:^|\s)(?:comments?|permalink|source|share|save)(?:\s|$)/i.test(line) && line.length < 80) ||
      /^\d+\s+comments?$/i.test(line) ||
      /^https?:\/\//i.test(line) ||
      /^(\[[^\]]+\]\s*)+$/i.test(line)
    ) {
      return false;
    }

    return true;
  });

  return lines.join('\n\n');
}

function stripRssSubmissionBoilerplate(value: string): string {
  return value
    .replace(
      /\s*submitted\s+by\s+\/?u\/[A-Za-z0-9_-]+(?:\s+to\s+\/?r\/[A-Za-z0-9_]+)?(?:\s+\[[^\]]+\])*\s*$/i,
      '',
    )
    .trim();
}

function postIdFromCommentsPath(value: string): string {
  const path = toPathname(value) || value;
  const id = path.match(/\/comments\/([^/?#]+)/i)?.[1] ?? '';

  try {
    return id ? decodeURIComponent(id) : '';
  } catch {
    return id;
  }
}

function collectNamesFromHtml(html: string, pattern: RegExp, query: string): string[] {
  const names: string[] = [];
  const seen = new Set<string>();

  for (const match of html.matchAll(pattern)) {
    const name = decodeXmlEntities(match[1] ?? '').trim();
    const key = name.toLowerCase();

    if (!name || seen.has(key) || !matchesSearchQuery(name, query)) {
      continue;
    }

    seen.add(key);
    names.push(name);
  }

  return names;
}

function titleFromPermalink(permalink: string): string {
  const slug = permalink.split('/').filter(Boolean).at(-1) ?? '';
  return decodeURIComponent(slug).replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim() || 'Untitled post';
}

function parseOldRedditSearchResults(
  html: string,
  upstreamPath: string,
  sourceBase: string,
): Array<{ kind: 't3'; data: Record<string, unknown> }> {
  const children: Array<{ kind: 't3'; data: Record<string, unknown> }> = [];
  const seen = new Set<string>();
  const fallbackSubreddit = inferSubredditFromPath(upstreamPath);

  for (const match of html.matchAll(/<div\b[^>]*\bclass=["'][^"']*\bsearch-result\b[^"']*["'][^>]*\bdata-fullname=["']t3_([^"']+)["'][^>]*>/gi)) {
    const id = (match[1] ?? '').trim();
    const key = id.toLowerCase();
    const block = id ? findHtmlTagBlockAt(html, 'div', match.index ?? 0) : null;

    if (!id || !block || seen.has(key)) {
      continue;
    }

    const titleLink = findFirstHtmlTagBlock(block.innerHtml, 'a', 'search-title');
    const commentsLink = findFirstHtmlTagBlock(block.innerHtml, 'a', 'search-comments');
    const outboundLink = findFirstHtmlTagBlock(block.innerHtml, 'a', 'search-link');
    const subredditLink = findFirstHtmlTagBlock(block.innerHtml, 'a', 'search-subreddit-link');
    const authorLink = findFirstHtmlTagBlock(block.innerHtml, 'a', 'author');
    const thumbnailLink = findFirstHtmlTagBlock(block.innerHtml, 'a', 'thumbnail');
    const permalinkUrl = normalizeUrlCandidate(
      readHtmlAttribute(titleLink?.openTag ?? '', 'href') || readHtmlAttribute(commentsLink?.openTag ?? '', 'href'),
      sourceBase,
    );
    const permalink = toPathname(permalinkUrl);

    if (!permalink || !/\/comments\//i.test(permalink)) {
      continue;
    }

    const title = stripHtml(titleLink?.innerHtml ?? '') || titleFromPermalink(permalink);
    const outboundUrl = normalizeUrlCandidate(readHtmlAttribute(outboundLink?.openTag ?? '', 'href'), sourceBase);
    const thumbnailTag = thumbnailLink?.innerHtml.match(/<img\b[^>]*>/i)?.[0] ?? '';
    const thumbnailUrl = fullSizeRedditImageUrl(normalizeUrlCandidate(readHtmlAttribute(thumbnailTag, 'src'), sourceBase));
    const subreddit = normalizeCommunityName(stripHtml(subredditLink?.innerHtml ?? '')) || inferSubredditFromPermalink(permalink, fallbackSubreddit);
    const author = normalizeUserName(stripHtml(authorLink?.innerHtml ?? '')) || '[unknown]';
    const scoreText =
      block.innerHtml.match(/<span\b[^>]*\bclass=["'][^"']*\bsearch-score\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i)?.[1] ?? '';
    const score = Number((stripHtml(scoreText).match(/[\d,.]+/)?.[0] ?? '0').replace(/,/g, '')) || 0;
    const commentsText = stripHtml(commentsLink?.innerHtml ?? '');
    const numComments = Number((commentsText.match(/[\d,.]+/)?.[0] ?? '0').replace(/,/g, '')) || 0;
    const createdTitle = block.innerHtml.match(/<time\b[^>]*title=["']([^"']+)["']/i)?.[1] ?? '';
    const createdMs = Date.parse(createdTitle);
    const knownEmbed = outboundUrl ? buildKnownEmbed(outboundUrl) : null;
    const isImage = Boolean(outboundUrl && isLikelyImageUrl(outboundUrl));
    const isVideo = Boolean(outboundUrl && isLikelyVideoUrl(outboundUrl) && !knownEmbed);
    const finalUrl = outboundUrl || permalinkUrl || `https://www.reddit.com${permalink}`;
    const data: Record<string, unknown> = {
      id,
      name: `t3_${id}`,
      title,
      author,
      subreddit,
      permalink,
      score,
      ups: score,
      num_comments: numComments,
      created_utc: Number.isFinite(createdMs) ? Math.floor(createdMs / 1000) : 0,
      selftext: '',
      over_18: false,
      url: finalUrl,
      url_overridden_by_dest: finalUrl,
      domain: getUrlHostname(finalUrl),
      is_self: !outboundUrl,
      post_hint: knownEmbed ? 'rich:video' : isVideo ? 'hosted:video' : isImage ? 'image' : outboundUrl ? 'link' : undefined,
    };

    if (thumbnailUrl) {
      data.thumbnail = thumbnailUrl;
      data.preview = {
        images: [{ source: { url: thumbnailUrl } }],
      };
    }

    if (knownEmbed && outboundUrl) {
      const mediaObject = {
        oembed: {
          provider_name: knownEmbed.provider,
          thumbnail_url: thumbnailUrl || undefined,
          html: `<iframe src="${knownEmbed.embedUrl}" allowfullscreen></iframe>`,
        },
      };
      data.media = mediaObject;
      data.secure_media = mediaObject;
    } else if (isVideo && outboundUrl) {
      const videoUrl = /\.gifv(?:[?#]|$)/i.test(outboundUrl) ? outboundUrl.replace(/\.gifv(?=[?#]|$)/i, '.mp4') : outboundUrl;
      const redditVideo = {
        fallback_url: videoUrl,
        hls_url: /\.m3u8(?:[?#]|$)/i.test(videoUrl) ? videoUrl : undefined,
      };
      data.is_video = true;
      data.media = { reddit_video: redditVideo };
      data.secure_media = { reddit_video: redditVideo };
    }

    seen.add(key);
    children.push({ kind: 't3', data });
  }

  return children;
}

type OldRedditGalleryItem = {
  mediaId: string;
  url: string;
  width?: number;
  height?: number;
  mimeType: string;
};

function readOldRedditNumber(value: string): number {
  const parsed = Number(value.replace(/,/g, '').trim());
  return Number.isFinite(parsed) ? parsed : 0;
}

function readOldRedditCompactNumber(value: string): number {
  const match = value.replace(/,/g, '').match(/(-?\d+(?:\.\d+)?)\s*([km])?/i);

  if (!match) {
    return 0;
  }

  const parsed = Number(match[1]);
  const suffix = match[2]?.toLowerCase();
  const multiplier = suffix === 'm' ? 1_000_000 : suffix === 'k' ? 1_000 : 1;
  return Number.isFinite(parsed) ? Math.round(parsed * multiplier) : 0;
}

function readOldRedditScore(innerHtml: string): number {
  let fallback = 0;

  for (const match of innerHtml.matchAll(/<div\b[^>]*\bclass=["'][^"']*\bscore\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/gi)) {
    const openTag = match[0].match(/^<div\b[^>]*>/i)?.[0] ?? '';
    const title = readHtmlAttribute(openTag, 'title');
    const value = readOldRedditCompactNumber(title || stripHtml(match[1] ?? ''));

    if (value) {
      fallback = value;
    }
  }

  return fallback;
}

function readOldRedditBoolean(value: string): boolean {
  return /^(?:1|true|yes)$/i.test(value.trim());
}

function oldRedditThumbnail(innerHtml: string, sourceBase: string): string {
  const thumbnailBlock = findFirstHtmlTagBlock(innerHtml, 'a', 'thumbnail');
  const imageTag = thumbnailBlock?.innerHtml.match(/<img\b[^>]*>/i)?.[0] ?? '';
  return imageTag
    ? fullSizeRedditImageUrl(normalizeUrlCandidate(readHtmlAttribute(imageTag, 'src'), sourceBase))
    : '';
}

function oldRedditGalleryItems(innerHtml: string, sourceBase: string, fallbackThumbnail = ''): OldRedditGalleryItem[] {
  const items: OldRedditGalleryItem[] = [];
  const seenUrls = new Set<string>();
  const usedIds = new Set<string>();

  const addItem = (rawUrl: string, preferredId = '', width?: number, height?: number): void => {
    const url = fullSizeRedditImageUrl(normalizeUrlCandidate(rawUrl, sourceBase));

    if (!url || seenUrls.has(url)) {
      return;
    }

    const slug = toPathname(url).split('/').filter(Boolean).at(-1) ?? '';
    const baseId = preferredId || slug.replace(/\.[a-z0-9]+$/i, '') || `gallery-${items.length}`;
    let mediaId = baseId;
    let suffix = 1;

    while (usedIds.has(mediaId)) {
      mediaId = `${baseId}-${suffix}`;
      suffix += 1;
    }

    seenUrls.add(url);
    usedIds.add(mediaId);
    items.push({ mediaId, url, width, height, mimeType: mimeFromUrl(url) });
  };

  const anchorPattern = /<a\b[^>]*>/gi;

  for (let match = anchorPattern.exec(innerHtml); match; match = anchorPattern.exec(innerHtml)) {
    if (!hasHtmlClass(match[0], 'gallery-item-thumbnail-link')) {
      continue;
    }

    const block = findHtmlTagBlockAt(innerHtml, 'a', match.index);

    if (!block) {
      continue;
    }

    const imageTag = block.innerHtml.match(/<img\b[^>]*>/i)?.[0] ?? '';
    const width = readOldRedditNumber(readHtmlAttribute(imageTag, 'width')) || undefined;
    const height = readOldRedditNumber(readHtmlAttribute(imageTag, 'height')) || undefined;
    addItem(readHtmlAttribute(block.openTag, 'href'), '', width, height);
    anchorPattern.lastIndex = block.end;
  }

  if (items.length === 0) {
    const tilePattern = /<div\b[^>]*>/gi;

    for (let match = tilePattern.exec(innerHtml); match; match = tilePattern.exec(innerHtml)) {
      if (!hasHtmlClass(match[0], 'gallery-tile')) {
        continue;
      }

      const block = findHtmlTagBlockAt(innerHtml, 'div', match.index);

      if (!block) {
        continue;
      }

      const imageTag = block.innerHtml.match(/<img\b[^>]*>/i)?.[0] ?? '';
      const width = readOldRedditNumber(readHtmlAttribute(imageTag, 'width')) || undefined;
      const height = readOldRedditNumber(readHtmlAttribute(imageTag, 'height')) || undefined;
      addItem(
        readHtmlAttribute(imageTag, 'src'),
        readHtmlAttribute(block.openTag, 'data-media-id'),
        width,
        height,
      );
      tilePattern.lastIndex = block.end;
    }
  }

  if (items.length === 0 && fallbackThumbnail) {
    addItem(fallbackThumbnail);
  }

  return items;
}

function setOldRedditPreview(
  data: Record<string, unknown>,
  url: string,
  width?: number,
  height?: number,
): void {
  if (!url) {
    return;
  }

  data.preview = {
    enabled: true,
    images: [{ source: { url, width, height }, resolutions: [] }],
  };
}

function applyOldRedditScopedMedia(
  data: Record<string, unknown>,
  openTag: string,
  innerHtml: string,
  sourceBase: string,
  thumbnail: string,
  isGallery: boolean,
): void {
  if (data.is_self) {
    return;
  }

  const outboundUrl = getStringField(data, 'url_overridden_by_dest') || getStringField(data, 'url');

  if (isGallery) {
    const gallery = oldRedditGalleryItems(innerHtml, sourceBase, thumbnail);

    if (gallery.length > 0) {
      const mediaMetadata: Record<string, unknown> = {};

      for (const item of gallery) {
        mediaMetadata[item.mediaId] = {
          status: 'valid',
          e: item.mimeType === 'image/gif' ? 'AnimatedImage' : 'Image',
          m: item.mimeType,
          s: {
            u: item.url,
            gif: item.mimeType === 'image/gif' ? item.url : undefined,
            x: item.width,
            y: item.height,
          },
          p: [],
        };
      }

      data.is_gallery = true;
      data.gallery_data = {
        items: gallery.map((item, index) => ({ media_id: item.mediaId, id: index })),
      };
      data.media_metadata = mediaMetadata;
      data.post_hint = 'image';
      setOldRedditPreview(data, gallery[0].url, gallery[0].width, gallery[0].height);
      return;
    }
  }

  const videoTag =
    innerHtml.match(
      /<[^>]*\b(?:data-hls-url|data-mpd-url|data-dash-url|data-fallback-url|data-video-url|data-mp4-url)=(?:"[^"]*"|'[^']*')[^>]*>/i,
    )?.[0] ?? '';
  const sourceTag = innerHtml.match(/<source\b[^>]*>/i)?.[0] ?? '';
  const dataKind = (
    readHtmlAttribute(openTag, 'data-post-type') ||
    readHtmlAttribute(openTag, 'data-type') ||
    readHtmlAttribute(openTag, 'data-kind')
  ).toLowerCase();
  const videoId = getVRedditVideoId(outboundUrl);
  const hlsUrl =
    normalizeUrlCandidate(
      readHtmlAttribute(videoTag, 'data-hls-url') || readHtmlAttribute(videoTag, 'data-video-hls-url'),
      sourceBase,
    ) ||
    (videoId ? `https://v.redd.it/${videoId}/HLSPlaylist.m3u8` : '');
  const dashUrl = normalizeUrlCandidate(
    readHtmlAttribute(videoTag, 'data-mpd-url') || readHtmlAttribute(videoTag, 'data-dash-url'),
    sourceBase,
  );
  const derivedHlsUrl = /DASHPlaylist\.mpd/i.test(dashUrl)
    ? dashUrl.replace(/DASHPlaylist\.mpd/i, 'HLSPlaylist.m3u8')
    : '';
  const explicitFallback = normalizeUrlCandidate(
    readHtmlAttribute(videoTag, 'data-fallback-url') ||
      readHtmlAttribute(videoTag, 'data-video-url') ||
      readHtmlAttribute(videoTag, 'data-mp4-url') ||
      readHtmlAttribute(videoTag, 'src') ||
      readHtmlAttribute(sourceTag, 'src'),
    sourceBase,
  );
  const directVideoUrl = isLikelyVideoUrl(outboundUrl)
    ? outboundUrl.replace(/\.gifv(?=[?#]|$)/i, '.mp4')
    : '';

  if (videoTag || /^(?:video|gif|hosted:video)$/.test(dataKind) || videoId || directVideoUrl) {
    const fallbackUrl = explicitFallback || directVideoUrl || hlsUrl || derivedHlsUrl;

    if (fallbackUrl) {
      const width = readOldRedditNumber(readHtmlAttribute(videoTag, 'data-video-width')) || undefined;
      const height = readOldRedditNumber(readHtmlAttribute(videoTag, 'data-video-height')) || undefined;
      const isGif = readOldRedditBoolean(readHtmlAttribute(videoTag, 'data-is-gif')) || /\.gifv(?:[?#]|$)/i.test(outboundUrl);
      const redditVideo = {
        fallback_url: fallbackUrl,
        hls_url: hlsUrl || derivedHlsUrl || undefined,
        dash_url: dashUrl || undefined,
        width,
        height,
        is_gif: isGif,
      };

      data.is_video = true;
      data.post_hint = 'hosted:video';
      data.media = { reddit_video: redditVideo };
      data.secure_media = { reddit_video: redditVideo };
      setOldRedditPreview(data, thumbnail, width, height);
      return;
    }
  }

  if (isLikelyImageUrl(outboundUrl)) {
    data.post_hint = 'image';
    setOldRedditPreview(data, fullSizeRedditImageUrl(outboundUrl));
    return;
  }

  const knownEmbed = buildKnownEmbed(outboundUrl);
  const iframeEmbedUrl = findIframeEmbedUrl(innerHtml, sourceBase);
  const embedUrl = knownEmbed?.embedUrl || iframeEmbedUrl;

  if (embedUrl) {
    const mediaObject = {
      oembed: {
        provider_name: knownEmbed?.provider || inferProviderName(outboundUrl || embedUrl),
        thumbnail_url: thumbnail || undefined,
        html: `<iframe src="${embedUrl}" allowfullscreen></iframe>`,
      },
    };
    data.post_hint = 'rich:video';
    data.media = mediaObject;
    data.secure_media = mediaObject;
  } else {
    data.post_hint = 'link';
  }

  setOldRedditPreview(data, thumbnail);
}

function parseOldRedditPostBlock(
  openTag: string,
  innerHtml: string,
  upstreamPath: string,
  sourceBase: string,
): { kind: 't3'; data: Record<string, unknown> } | null {
  const fullname = readHtmlAttribute(openTag, 'data-fullname');
  const id = fullname.replace(/^t3_/i, '') || readHtmlAttribute(openTag, 'id').replace(/^thing_t3_/i, '');

  if (!id) {
    return null;
  }

  const rawPermalink = readHtmlAttribute(openTag, 'data-permalink');
  const permalinkUrl = normalizeUrlCandidate(rawPermalink, sourceBase);
  const permalink = toPathname(permalinkUrl) || (rawPermalink.startsWith('/') ? normalizePathname(rawPermalink) : '');

  if (!permalink || !/\/comments\//i.test(permalink)) {
    return null;
  }

  const titleBlock = findFirstHtmlTagBlock(innerHtml, 'a', 'title');
  const title = stripHtml(titleBlock?.innerHtml ?? '') || titleFromPermalink(permalink);
  const fallbackSubreddit = inferSubredditFromPermalink(permalink, inferSubredditFromPath(upstreamPath));
  const subreddit = normalizeCommunityName(readHtmlAttribute(openTag, 'data-subreddit')) || fallbackSubreddit;
  const author = normalizeUserName(readHtmlAttribute(openTag, 'data-author')) || '[unknown]';
  const bodyBlock = findFirstHtmlTagBlock(innerHtml, 'div', 'usertext-body');
  const selftext = bodyBlock ? htmlToMarkdown(bodyBlock.innerHtml) : '';
  const rawDomain = readHtmlAttribute(openTag, 'data-domain');
  const titleHref = readHtmlAttribute(titleBlock?.openTag ?? '', 'href');
  const outboundCandidate = normalizeUrlCandidate(
    readHtmlAttribute(openTag, 'data-url') || titleHref,
    sourceBase,
  );
  const isSelf =
    rawDomain.toLowerCase().startsWith('self.') ||
    isCommentPermalinkUrl(outboundCandidate, permalink, id) ||
    !outboundCandidate;
  const finalUrl = isSelf
    ? `https://www.reddit.com${permalink}`
    : outboundCandidate || `https://www.reddit.com${permalink}`;
  const timestamp = readOldRedditNumber(readHtmlAttribute(openTag, 'data-timestamp'));
  const timeTag = innerHtml.match(/<time\b[^>]*>/i)?.[0] ?? '';
  const fallbackCreatedMs = Date.parse(
    readHtmlAttribute(timeTag, 'datetime') || readHtmlAttribute(timeTag, 'title'),
  );
  const createdUtc = timestamp > 0
    ? Math.floor(timestamp > 10_000_000_000 ? timestamp / 1000 : timestamp)
    : Number.isFinite(fallbackCreatedMs)
      ? Math.floor(fallbackCreatedMs / 1000)
      : 0;
  const commentsBlock = findFirstHtmlTagBlock(innerHtml, 'a', 'comments');
  const score =
    readOldRedditNumber(readHtmlAttribute(openTag, 'data-score')) ||
    readOldRedditScore(innerHtml);
  const numComments =
    readOldRedditNumber(readHtmlAttribute(openTag, 'data-comments-count')) ||
    readOldRedditCompactNumber(
      readHtmlAttribute(commentsBlock?.openTag ?? '', 'title') || stripHtml(commentsBlock?.innerHtml ?? ''),
    );
  const thumbnail = oldRedditThumbnail(innerHtml, sourceBase);
  const data: Record<string, unknown> = {
    id,
    name: `t3_${id}`,
    title,
    author,
    subreddit,
    permalink,
    score,
    ups: score,
    num_comments: numComments,
    created_utc: createdUtc,
    selftext,
    over_18:
      readOldRedditBoolean(readHtmlAttribute(openTag, 'data-nsfw')) ||
      hasHtmlClass(openTag, 'over18') ||
      /\bnsfw-stamp\b/i.test(innerHtml),
    url: finalUrl,
    url_overridden_by_dest: finalUrl,
    domain: isSelf ? rawDomain || `self.${subreddit}` : getUrlHostname(finalUrl) || rawDomain,
    is_self: isSelf,
  };

  const flairMatch = innerHtml.match(
    /<[^>]*\bclass=["'][^"']*\blinkflairlabel\b[^"']*["'][^>]*>([\s\S]*?)<\//i,
  );
  const flair = stripHtml(flairMatch?.[1] ?? '');

  if (flair) {
    data.link_flair_text = flair;
  }

  if (thumbnail) {
    data.thumbnail = thumbnail;
  }

  applyOldRedditScopedMedia(
    data,
    openTag,
    innerHtml,
    sourceBase,
    thumbnail,
    readOldRedditBoolean(readHtmlAttribute(openTag, 'data-is-gallery')) ||
      /\/gallery\//i.test(finalUrl) ||
      /\bgallery-item-thumbnail-link\b/i.test(innerHtml),
  );

  return { kind: 't3', data };
}

function parseOldRedditPostChildren(
  html: string,
  upstreamPath: string,
  sourceBase: string,
): Array<{ kind: 't3'; data: Record<string, unknown> }> {
  const children: Array<{ kind: 't3'; data: Record<string, unknown> }> = [];
  const seen = new Set<string>();
  const tagPattern = /<div\b[^>]*>/gi;

  for (let match = tagPattern.exec(html); match; match = tagPattern.exec(html)) {
    const openTag = match[0];
    const fullname = readHtmlAttribute(openTag, 'data-fullname');

    if (!hasHtmlClass(openTag, 'thing') || !/^t3_[A-Za-z0-9]+$/i.test(fullname)) {
      continue;
    }

    const id = fullname.replace(/^t3_/i, '').toLowerCase();
    const block = findHtmlTagBlockAt(html, 'div', match.index);

    if (!block || seen.has(id)) {
      continue;
    }

    const child = parseOldRedditPostBlock(openTag, block.innerHtml, upstreamPath, sourceBase);

    if (child) {
      seen.add(id);
      children.push(child);
    }

    tagPattern.lastIndex = block.end;
  }

  return children;
}

export function parseOldRedditListing(
  html: string,
  upstreamPath: string,
  sourceBase = 'https://old.reddit.com',
): unknown | null {
  const allChildren = parseOldRedditPostChildren(html, upstreamPath, sourceBase);

  if (allChildren.length === 0) {
    return null;
  }

  const pageSize = Math.min(getRequestedListingLimit(upstreamPath), 25);
  const startIndex = getPaginatedStartIndex(allChildren, upstreamPath, true);

  if (startIndex === null) {
    return null;
  }

  const children = allChildren.slice(startIndex, startIndex + pageSize);

  if (children.length === 0) {
    return null;
  }

  return {
    kind: 'Listing',
    data: {
      after:
        getSyntheticRssAfter(allChildren, upstreamPath, pageSize, startIndex) ??
        getHtmlListingNextAfter(html, upstreamPath, sourceBase),
      before: null,
      children,
    },
  };
}

function parseHtmlPostLinks(html: string, upstreamPath: string, sourceBase: string): Array<{ kind: 't3'; data: Record<string, unknown> }> {
  const children: Array<{ kind: 't3'; data: Record<string, unknown> }> = [];
  const seen = new Set<string>();
  const fallbackSubreddit = inferSubredditFromPath(upstreamPath);

  for (const match of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const attrs = match[1] ?? '';
    const href = attrs.match(/\shref=["']([^"']+)["']/i)?.[1] ?? '';
    const url = normalizeUrlCandidate(href, sourceBase);

    if (!url) {
      continue;
    }

    const pathname = (() => {
      try {
        return new URL(url).pathname;
      } catch {
        return '';
      }
    })();
    const id = pathname.match(/\/comments\/([^/]+)/i)?.[1] ?? '';
    const permalink = pathname.match(/^\/r\/[^/]+\/comments\/[^/]+/i) ? pathname : '';
    const key = id.toLowerCase();

    if (!id || !permalink || seen.has(key)) {
      continue;
    }

    const rawTitle = stripHtml(match[2] ?? '');
    const title = rawTitle && !/^comments?$/i.test(rawTitle) ? rawTitle : titleFromPermalink(permalink);
    const subreddit = inferSubredditFromPermalink(permalink, fallbackSubreddit);
    seen.add(key);
    children.push({
      kind: 't3',
      data: {
        id,
        name: `t3_${id}`,
        title,
        author: '[unknown]',
        subreddit,
        permalink,
        score: 0,
        ups: 0,
        num_comments: 0,
        created_utc: 0,
        selftext: '',
        over_18: false,
        url,
        url_overridden_by_dest: url,
        domain: getUrlHostname(url),
        is_self: false,
        post_hint: 'link',
      },
    });
  }

  return children;
}

function parseHtmlListing(html: string, upstreamPath: string, sourceBase: string): unknown | null {
  const oldRedditPayload = parseOldRedditListing(html, upstreamPath, sourceBase);

  if (oldRedditPayload) {
    return oldRedditPayload;
  }

  const pageSize = Math.min(getRequestedListingLimit(upstreamPath), 25);
  const nativeAfter = getHtmlListingNextAfter(html, upstreamPath, sourceBase);
  const allChildren = parseOldRedditSearchResults(html, upstreamPath, sourceBase);
  const childrenSource = allChildren.length > 0 ? allChildren : parseHtmlPostLinks(html, upstreamPath, sourceBase);
  const startIndex = getPaginatedStartIndex(childrenSource, upstreamPath, true);

  if (startIndex === null) {
    return null;
  }

  const children = childrenSource.slice(startIndex, startIndex + pageSize);

  if (children.length === 0) {
    return null;
  }

  return {
    kind: 'Listing',
    data: {
      after: getSyntheticRssAfter(childrenSource, upstreamPath, pageSize, startIndex) ?? nativeAfter,
      before: null,
      children,
    },
  };
}

function isEddritInstance(base: string): boolean {
  try {
    return new URL(base).hostname.toLowerCase().includes('eddrit');
  } catch {
    return false;
  }
}

// Eddrit and some Redlib mirrors sit behind the Anubis proof-of-work wall, which answers
// with an HTTP 200 HTML challenge page. Detect it so it is treated as a failure, never parsed.
function isAnubisChallenge(body: string): boolean {
  return (
    /making sure you(?:&#39;|')re not a bot/i.test(body) ||
    body.includes('anubis_challenge') ||
    body.includes('/.within.website/x/cmd/anubis')
  );
}

// Public instances increasingly hide behind anti-bot walls that answer with an interstitial
// instead of Reddit-shaped content: Anubis (above), go-away (Angie/HTTP 418), and Cloudflare's
// "Just a moment" challenge. Treat any of them as a failure so the instance is skipped and
// cooled down rather than parsed into a bogus post.
function isInstanceChallenge(body: string): boolean {
  return (
    isAnubisChallenge(body) ||
    /\bgo-away\b/i.test(body) ||
    /\bwhoa there\b/i.test(body) ||
    /checking (?:you are|if you are|if the site connection is secure)/i.test(body) ||
    /just a moment\b/i.test(body) ||
    /cf-browser-verification|challenge-platform|__cf_chl/i.test(body)
  );
}

function looksRedlibHtml(body: string): boolean {
  return (
    /\bclass=["'][^"']*\bpost_header\b/i.test(body) ||
    /\bclass=["'][^"']*\bpost_media_content\b/i.test(body) ||
    /\bid=["']comment_count["']/i.test(body) ||
    /<div\b[^>]*\bclass=["'][^"']*\bpost\b[^"']*["'][^>]*\bid=/i.test(body)
  );
}

function toPathname(url: string): string {
  try {
    return normalizePathname(new URL(url).pathname);
  } catch {
    return '';
  }
}

function urlWidthParam(url: string): number | undefined {
  try {
    const width = Number(new URL(url).searchParams.get('width'));
    return Number.isFinite(width) && width > 0 ? width : undefined;
  } catch {
    return undefined;
  }
}

function fullSizeRedditImageUrl(url: string): string {
  try {
    const parsed = new URL(url);
    const pathname = parsed.pathname;
    const previewMatch = pathname.match(/^\/preview\/pre\/(.+)$/i);

    if (previewMatch) {
      return `${parsed.origin}/img/${previewMatch[1]}`;
    }

    if (parsed.hostname.toLowerCase() === 'preview.redd.it') {
      const imageName = pathname.split('/').filter(Boolean).at(-1);
      return imageName ? `https://i.redd.it/${imageName}` : url;
    }
  } catch {
    // Keep the original URL if it cannot be parsed.
  }

  return url;
}

function mimeFromUrl(url: string): string {
  const path = getUrlPathname(url);

  if (/\.png(?:[?#]|$)/i.test(path)) {
    return 'image/png';
  }
  if (/\.gif(?:[?#]|$)/i.test(path)) {
    return 'image/gif';
  }
  if (/\.webp(?:[?#]|$)/i.test(path)) {
    return 'image/webp';
  }

  return 'image/jpeg';
}

function findRedlibPostBlocks(html: string): Array<{ openTag: string; block: HtmlTagBlock }> {
  const blocks: Array<{ openTag: string; block: HtmlTagBlock }> = [];
  const tagPattern = /<div\b[^>]*>/gi;

  for (let match = tagPattern.exec(html); match; match = tagPattern.exec(html)) {
    const openTag = match[0];

    // Listing posts are `<div class="post" id="...">`; the detail-page post is
    // `<div class="post highlighted">` with no id, so don't require an id here.
    if (!hasHtmlClass(openTag, 'post')) {
      continue;
    }

    const block = findHtmlTagBlockAt(html, 'div', match.index);

    if (!block) {
      continue;
    }

    blocks.push({ openTag, block });
    tagPattern.lastIndex = block.end;
  }

  return blocks;
}

function redlibVideoMedia(
  innerHtml: string,
  sourceBase: string,
): { fallbackUrl: string; hlsUrl?: string; width?: number; height?: number } | null {
  const videoBlock = findFirstHtmlTagBlock(innerHtml, 'video', 'post_media_video');

  if (!videoBlock) {
    return null;
  }

  let mp4 = '';
  let hls = '';
  const videoSrc = normalizeUrlCandidate(readHtmlAttribute(videoBlock.openTag, 'src'), sourceBase);

  if (videoSrc) {
    if (/\.m3u8(?:[?#]|$)/i.test(videoSrc) || /\/hls\//i.test(videoSrc)) {
      hls = videoSrc;
    } else {
      mp4 = videoSrc;
    }
  }

  for (const match of videoBlock.innerHtml.matchAll(/<source\b[^>]*>/gi)) {
    const tag = match[0];
    const src = normalizeUrlCandidate(readHtmlAttribute(tag, 'src'), sourceBase);

    if (!src) {
      continue;
    }

    const type = readHtmlAttribute(tag, 'type').toLowerCase();

    if (type.includes('mpegurl') || /\.m3u8(?:[?#]|$)/i.test(src) || /\/hls\//i.test(src)) {
      hls = hls || src;
    } else {
      mp4 = mp4 || src;
    }
  }

  if (!mp4 && hls) {
    const idMatch = hls.match(/\/hls\/([^/?#]+)\//i);

    if (idMatch) {
      try {
        mp4 = `${new URL(hls).origin}/vid/${idMatch[1]}/CMAF`;
      } catch {
        // Keep HLS as the only source if the URL cannot be parsed.
      }
    }
  }

  if (!mp4 && !hls) {
    return null;
  }

  const width = Number(readHtmlAttribute(videoBlock.openTag, 'width')) || undefined;
  const height = Number(readHtmlAttribute(videoBlock.openTag, 'height')) || undefined;

  return { fallbackUrl: mp4 || hls, hlsUrl: hls || undefined, width, height };
}

function redlibPostMediaHint(innerHtml: string): string {
  const postTypeMatch = innerHtml.match(/<!--\s*post_type:\s*([a-z0-9:_-]+)\s*-->/i);

  if (postTypeMatch?.[1]) {
    return postTypeMatch[1].toLowerCase();
  }

  const thumbBlock = findFirstHtmlTagBlock(innerHtml, 'a', 'post_thumbnail');
  const thumbnailLabel = thumbBlock ? stripHtml(thumbBlock.innerHtml).toLowerCase() : '';

  if (/\bvideo\b/.test(thumbnailLabel)) {
    return 'video';
  }

  if (/\bgallery\b/.test(thumbnailLabel)) {
    return 'gallery';
  }

  if (/\bimage\b/.test(thumbnailLabel)) {
    return 'image';
  }

  return '';
}

function redlibImageSource(
  innerHtml: string,
  sourceBase: string,
): { url: string; width?: number; height?: number } | null {
  const anchorBlock = findFirstHtmlTagBlock(innerHtml, 'a', 'post_media_image');
  let href = anchorBlock ? readHtmlAttribute(anchorBlock.openTag, 'href') : '';

  if (!href) {
    const contentBlock = findFirstHtmlTagBlock(innerHtml, 'div', 'post_media_content');
    const imgTag = contentBlock ? contentBlock.innerHtml.match(/<img\b[^>]*>/i)?.[0] ?? '' : '';
    href = imgTag ? readHtmlAttribute(imgTag, 'src') : '';
  }

  const url = fullSizeRedditImageUrl(normalizeUrlCandidate(href, sourceBase));

  if (!url) {
    return null;
  }

  if (!/^\/(?:preview|img)\//i.test(toPathname(url)) && !isLikelyImageUrl(url)) {
    return null;
  }

  return { url, width: urlWidthParam(url) };
}

function redlibGalleryItems(
  innerHtml: string,
  sourceBase: string,
): Array<{ mediaId: string; url: string; width?: number; mimeType: string }> {
  const galleryBlock = findFirstHtmlTagBlock(innerHtml, 'div', 'gallery');

  if (!galleryBlock) {
    return [];
  }

  const items: Array<{ mediaId: string; url: string; width?: number; mimeType: string }> = [];
  const seen = new Set<string>();

  for (const match of galleryBlock.innerHtml.matchAll(/<figure\b[^>]*>([\s\S]*?)<\/figure>/gi)) {
    const figureHtml = match[1] ?? '';
    const anchorTag = figureHtml.match(/<a\b[^>]*>/i)?.[0] ?? '';
    let href = anchorTag ? readHtmlAttribute(anchorTag, 'href') : '';

    if (!href) {
      const imgTag = figureHtml.match(/<img\b[^>]*>/i)?.[0] ?? '';
      href = imgTag ? readHtmlAttribute(imgTag, 'src') : '';
    }

    const url = fullSizeRedditImageUrl(normalizeUrlCandidate(href, sourceBase));

    if (!url || seen.has(url)) {
      continue;
    }

    seen.add(url);
    const slug = toPathname(url).split('/').filter(Boolean).at(-1) ?? '';
    const mediaId = slug.replace(/\.[a-z0-9]+$/i, '') || `g${items.length}`;
    items.push({ mediaId, url, width: urlWidthParam(url), mimeType: mimeFromUrl(url) });
  }

  return items;
}

function redlibThumbnail(innerHtml: string, sourceBase: string): string {
  const videoTag = innerHtml.match(/<video\b[^>]*>/i)?.[0] ?? '';
  const poster = videoTag ? normalizeUrlCandidate(readHtmlAttribute(videoTag, 'poster'), sourceBase) : '';

  if (poster) {
    return poster;
  }

  const thumbBlock = findFirstHtmlTagBlock(innerHtml, 'a', 'post_thumbnail');
  const contentBlock = findFirstHtmlTagBlock(innerHtml, 'div', 'post_media_content');
  const imgTag =
    (thumbBlock ? thumbBlock.innerHtml.match(/<img\b[^>]*>/i)?.[0] : undefined) ??
    (contentBlock ? contentBlock.innerHtml.match(/<img\b[^>]*>/i)?.[0] : undefined) ??
    '';
  const src = imgTag ? readHtmlAttribute(imgTag, 'src') : '';

  return normalizeUrlCandidate(src, sourceBase);
}

function redlibOutboundCandidates(innerHtml: string, sourceBase: string): string[] {
  const candidates: string[] = [];
  const thumbBlock = findFirstHtmlTagBlock(innerHtml, 'a', 'post_thumbnail');

  if (thumbBlock) {
    candidates.push(readHtmlAttribute(thumbBlock.openTag, 'href'));
  }

  const linkTag = innerHtml.match(/<a\b[^>]*\bclass=["'][^"']*\bpost_(?:url|link)\b[^"']*["'][^>]*>/i)?.[0] ?? '';

  if (linkTag) {
    candidates.push(readHtmlAttribute(linkTag, 'href'));
  }

  const detailLinkTag = innerHtml.match(/<a\b[^>]*\bid=["']post_url["'][^>]*>/i)?.[0] ?? '';

  if (detailLinkTag) {
    candidates.push(readHtmlAttribute(detailLinkTag, 'href'));
  }

  return [...new Set(candidates.map((href) => normalizeUrlCandidate(href, sourceBase)).filter(Boolean))];
}

function redlibKnownEmbed(
  innerHtml: string,
  sourceBase: string,
): { provider: string; embedUrl: string; sourceUrl: string } | null {
  for (const url of redlibOutboundCandidates(innerHtml, sourceBase)) {
    const embed = buildKnownEmbed(url);

    if (embed) {
      return { provider: embed.provider, embedUrl: embed.embedUrl, sourceUrl: url };
    }
  }

  const iframeEmbedUrl = findIframeEmbedUrl(innerHtml, sourceBase);

  if (!iframeEmbedUrl) {
    return null;
  }

  const sourceUrl = redlibOutboundCandidates(innerHtml, sourceBase)[0] || iframeEmbedUrl;
  return {
    provider: inferProviderName(sourceUrl || iframeEmbedUrl),
    embedUrl: iframeEmbedUrl,
    sourceUrl,
  };
}

function redlibOutboundUrl(innerHtml: string, sourceBase: string, instanceHost: string): string {
  for (const url of redlibOutboundCandidates(innerHtml, sourceBase)) {
    const host = getUrlHostname(url);

    if (!host || host === instanceHost || isRedditNavigationUrl(url)) {
      continue;
    }

    return url;
  }

  return '';
}

function redlibListingCommentCount(innerHtml: string): number {
  const linkMatch = innerHtml.match(/<a\b[^>]*\bclass=["'][^"']*\bpost_comments\b[^"']*["'][^>]*>([\s\S]*?)<\/a>/i);
  const text = stripHtml(linkMatch?.[1] ?? '');
  const valueMatch = text.match(/([\d,.]+)\s*([km])?/i);

  if (!valueMatch) {
    return 0;
  }

  const parsed = Number((valueMatch[1] ?? '').replace(/,/g, ''));
  const multiplier = valueMatch[2]?.toLowerCase() === 'm' ? 1_000_000 : valueMatch[2]?.toLowerCase() === 'k' ? 1_000 : 1;

  return Number.isFinite(parsed) ? Math.round(parsed * multiplier) : 0;
}

function findRedlibTitleLink(
  titleHtml: string,
  sourceBase: string,
): { permalink: string; title: string } | null {
  let fallback: { permalink: string; title: string } | null = null;

  for (const match of titleHtml.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)) {
    const openTag = match[0].match(/^<a\b[^>]*>/i)?.[0] ?? '';

    if (!openTag || hasHtmlClass(openTag, 'post_flair')) {
      continue;
    }

    const permalink = toPathname(normalizeUrlCandidate(readHtmlAttribute(openTag, 'href'), sourceBase));
    const title = stripHtml(match[1] ?? '');

    if (!permalink && !title) {
      continue;
    }

    const candidate = { permalink, title };

    if (/\/comments\//i.test(permalink)) {
      return candidate;
    }

    fallback ??= candidate;
  }

  return fallback;
}

// Reconstruct a full Reddit `t3` post (with media) from a single Redlib `<div class="post">` block.
function parseRedlibPostBlock(
  openTag: string,
  innerHtml: string,
  upstreamPath: string,
  sourceBase: string,
  mediaPref: MediaPref,
  fallbackId = '',
): { kind: 't3'; data: Record<string, unknown> } | null {
  const id = readHtmlAttribute(openTag, 'id') || fallbackId;

  if (!id) {
    return null;
  }

  const fallbackSubreddit = inferSubredditFromPath(upstreamPath);
  const subredditMatch = innerHtml.match(
    /<a\b[^>]*\bclass=["'][^"']*\bpost_subreddit\b[^"']*["'][^>]*>([\s\S]*?)<\/a>/i,
  );
  const subreddit = normalizeCommunityName(stripHtml(subredditMatch?.[1] ?? '')) || fallbackSubreddit;

  const authorMatch = innerHtml.match(
    /<a\b[^>]*\bclass=["'][^"']*\bpost_author\b[^"']*["'][^>]*>([\s\S]*?)<\/a>/i,
  );
  const author = normalizeUserName(stripHtml(authorMatch?.[1] ?? '')) || '[unknown]';

  let title = '';
  let permalink = '';
  const titleBlock =
    findFirstHtmlTagBlock(innerHtml, 'h1', 'post_title') ?? findFirstHtmlTagBlock(innerHtml, 'h2', 'post_title');

  if (titleBlock) {
    const titleLink = findRedlibTitleLink(titleBlock.innerHtml, sourceBase);

    if (titleLink) {
      permalink = titleLink.permalink;
      title = titleLink.title;
    }

    if (!title) {
      const titleOnlyHtml = titleBlock.innerHtml
        .replace(/<a\b[^>]*\bclass=["'][^"']*\bpost_flair\b[^"']*["'][^>]*>[\s\S]*?<\/a>/gi, ' ')
        .replace(/<small\b[^>]*\bclass=["'][^"']*\b(?:nsfw|spoiler)\b[^"']*["'][^>]*>[\s\S]*?<\/small>/gi, ' ');
      title = stripHtml(titleOnlyHtml);
    }
  } else {
    const anchorBlock = findFirstHtmlTagBlock(innerHtml, 'a', 'post_title');

    if (anchorBlock) {
      permalink = toPathname(normalizeUrlCandidate(readHtmlAttribute(anchorBlock.openTag, 'href'), sourceBase));
      title = stripHtml(anchorBlock.innerHtml);
    }
  }

  if (!/\/comments\//i.test(permalink)) {
    permalink = `/r/${subreddit}/comments/${id}/`;
  }

  if (!title) {
    title = titleFromPermalink(permalink);
  }

  const scoreTag = innerHtml.match(/<[^>]*\bclass=["'][^"']*\bpost_score\b[^"']*["'][^>]*>/i)?.[0] ?? '';
  const scoreTitle = scoreTag ? readHtmlAttribute(scoreTag, 'title').replace(/,/g, '') : '';
  const score = /^\d+$/.test(scoreTitle) ? Number(scoreTitle) : 0;

  const flairMatch = innerHtml.match(/<[^>]*\bclass=["'][^"']*\bpost_flair\b[^"']*["'][^>]*>([\s\S]*?)<\//i);
  const flair = stripHtml(flairMatch?.[1] ?? '');

  const over18 = /\bclass=["'][^"']*\bnsfw\b/i.test(innerHtml) || hasHtmlClass(openTag, 'nsfw');

  const createdTag = innerHtml.match(/<[^>]*\bclass=["'][^"']*\bcreated\b[^"']*["'][^>]*>/i)?.[0] ?? '';
  const createdMs = Date.parse(createdTag ? readHtmlAttribute(createdTag, 'title') : '');

  const bodyBlock = findFirstHtmlTagBlock(innerHtml, 'div', 'post_body');
  const selftext = bodyBlock ? htmlToMarkdown(bodyBlock.innerHtml) : '';
  const thumbnail = redlibThumbnail(innerHtml, sourceBase);
  const instanceHost = getUrlHostname(sourceBase);

  const data: Record<string, unknown> = {
    id,
    name: `t3_${id}`,
    title,
    author,
    subreddit,
    permalink,
    score,
    ups: score,
    num_comments: redlibListingCommentCount(innerHtml),
    created_utc: Number.isFinite(createdMs) ? Math.floor(createdMs / 1000) : 0,
    selftext,
    over_18: over18,
    is_self: false,
  };

  if (flair && !/^(?:nsfw|oc|spoiler)$/i.test(flair)) {
    data.link_flair_text = flair;
  }

  if (thumbnail) {
    data.thumbnail = thumbnail;
  }

  const mediaHint = redlibPostMediaHint(innerHtml);

  if (mediaHint === 'video' || mediaHint === 'gif') {
    data.is_video = true;
    data.post_hint = 'hosted:video';
  } else if (mediaHint === 'gallery') {
    data.post_hint = 'gallery';
  }

  const embed = redlibKnownEmbed(innerHtml, sourceBase);
  const video = redlibVideoMedia(innerHtml, sourceBase);
  const gallery = redlibGalleryItems(innerHtml, sourceBase);
  const image = redlibImageSource(innerHtml, sourceBase);
  if (embed) {
    const mediaObject = {
      oembed: {
        provider_name: embed.provider,
        thumbnail_url: thumbnail || undefined,
        html: `<iframe src="${embed.embedUrl}" allowfullscreen></iframe>`,
      },
    };
    data.url = embed.sourceUrl;
    data.url_overridden_by_dest = embed.sourceUrl;
    data.domain = getUrlHostname(embed.sourceUrl);
    data.post_hint = 'rich:video';
    data.media = mediaObject;
    data.secure_media = mediaObject;
  } else if (video) {
    const redditVideo = {
      fallback_url: video.fallbackUrl,
      hls_url: video.hlsUrl,
      width: video.width,
      height: video.height,
      is_gif: mediaHint === 'gif',
    };
    data.is_video = true;
    data.post_hint = 'hosted:video';
    data.url = video.fallbackUrl;
    data.url_overridden_by_dest = video.fallbackUrl;
    data.domain = 'v.redd.it';
    data.media = { reddit_video: redditVideo };
    data.secure_media = { reddit_video: redditVideo };
  } else if (gallery.length > 0) {
    const mediaMetadata: Record<string, unknown> = {};

    for (const item of gallery) {
      mediaMetadata[item.mediaId] = {
        status: 'valid',
        e: 'Image',
        m: item.mimeType,
        s: { u: item.url, x: item.width },
        p: [],
      };
    }

    data.is_gallery = true;
    data.gallery_data = { items: gallery.map((item, index) => ({ media_id: item.mediaId, id: index })) };
    data.media_metadata = mediaMetadata;
    data.url = `https://www.reddit.com${permalink}`;
    data.domain = 'reddit.com';
    data.preview = {
      enabled: true,
      images: [{ source: { url: gallery[0].url, width: gallery[0].width }, resolutions: [] }],
    };
  } else if (image) {
    data.post_hint = 'image';
    data.url = image.url;
    data.url_overridden_by_dest = image.url;
    data.domain = getUrlHostname(image.url);
    data.preview = {
      enabled: true,
      images: [{ source: { url: image.url, width: image.width, height: image.height }, resolutions: [] }],
    };
  } else {
    const outbound = redlibOutboundUrl(innerHtml, sourceBase, instanceHost);

    if (outbound) {
      data.url = outbound;
      data.url_overridden_by_dest = outbound;
      data.domain = getUrlHostname(outbound);
      data.post_hint = 'link';
    } else if (thumbnail && mediaHint === 'gallery') {
      const fullImageUrl = fullSizeRedditImageUrl(thumbnail);

      data.post_hint = 'gallery';
      data.url = `https://www.reddit.com${permalink}`;
      data.url_overridden_by_dest = data.url;
      data.domain = 'reddit.com';
      data.preview = {
        enabled: true,
        images: [{ source: { url: fullImageUrl, width: urlWidthParam(fullImageUrl) }, resolutions: [] }],
      };
    } else if (thumbnail && mediaHint !== 'video' && mediaHint !== 'gif') {
      // Redlib sometimes collapses media posts to 140px preview thumbnails in listings.
      // Upgrade Reddit-hosted previews to the full image path before exposing them as media.
      const fullImageUrl = fullSizeRedditImageUrl(thumbnail);

      data.post_hint = 'image';
      data.url = fullImageUrl;
      data.url_overridden_by_dest = fullImageUrl;
      data.domain = getUrlHostname(fullImageUrl);
      data.preview = {
        enabled: true,
        images: [{ source: { url: fullImageUrl, width: urlWidthParam(fullImageUrl) }, resolutions: [] }],
      };
    } else {
      data.is_self = true;
      data.url = `https://www.reddit.com${permalink}`;
      data.domain = 'reddit.com';
    }
  }

  return { kind: 't3', data };
}

export function parseRedlibListing(html: string, upstreamPath: string, sourceBase: string, mediaPref: MediaPref): unknown | null {
  const pageSize = Math.min(getRequestedListingLimit(upstreamPath), 25);
  const nativeAfter = getHtmlListingNextAfter(html, upstreamPath, sourceBase);
  const allChildren = findRedlibPostBlocks(html)
    .map(({ openTag, block }) => parseRedlibPostBlock(openTag, block.innerHtml, upstreamPath, sourceBase, mediaPref))
    .filter((child): child is { kind: 't3'; data: Record<string, unknown> } => child !== null);

  if (allChildren.length === 0) {
    return null;
  }

  const startIndex = getPaginatedStartIndex(allChildren, upstreamPath, true);

  if (startIndex === null) {
    return null;
  }

  const children = allChildren.slice(startIndex, startIndex + pageSize);

  if (children.length === 0) {
    return null;
  }

  return {
    kind: 'Listing',
    data: {
      after: getSyntheticRssAfter(allChildren, upstreamPath, pageSize, startIndex) ?? nativeAfter,
      before: null,
      children,
    },
  };
}

export function parseRedlibCommentsResponse(html: string, upstreamPath: string, sourceBase: string, mediaPref: MediaPref): unknown | null {
  const postId = inferCommentThreadId(upstreamPath);
  const blocks = findRedlibPostBlocks(html);

  if (blocks.length === 0) {
    return null;
  }

  const chosen =
    blocks.find(({ openTag }) => readHtmlAttribute(openTag, 'id') === postId) ??
    blocks.find(({ openTag }) => hasHtmlClass(openTag, 'highlighted')) ??
    blocks[0];
  const postChild = parseRedlibPostBlock(chosen.openTag, chosen.block.innerHtml, upstreamPath, sourceBase, mediaPref, postId);

  if (!postChild) {
    return null;
  }

  const comments = parseHtmlCommentChildren(html);
  const commentCount = readHtmlCommentCount(html);
  postChild.data.num_comments = Math.max(commentCount, comments.length, Number(postChild.data.num_comments) || 0);

  return [
    {
      kind: 'Listing',
      data: {
        after: null,
        before: null,
        children: [postChild],
      },
    },
    {
      kind: 'Listing',
      data: {
        after: null,
        before: null,
        children: comments,
      },
    },
  ];
}

function readHtmlCommentId(openTag: string): string {
  const raw = readHtmlAttribute(openTag, 'data-fullname') || readHtmlAttribute(openTag, 'id');
  return raw.replace(/^thing_/i, '').replace(/^t1_/i, '') || raw;
}

function readHtmlCommentAuthor(openTag: string, commentHtml: string): string {
  const attributeAuthor = readHtmlAttribute(openTag, 'data-author');

  if (attributeAuthor) {
    return normalizeUserName(attributeAuthor) || '[unknown]';
  }

  const authorMatch = commentHtml.match(/<a\b[^>]*\bclass=["'][^"']*\b(?:comment_author|author)\b[^"']*["'][^>]*>([\s\S]*?)<\/a>/i);
  return normalizeUserName(stripHtml(authorMatch?.[1] ?? '')) || '[unknown]';
}

function readHtmlCommentBody(commentHtml: string): string {
  const bodyBlock =
    findFirstHtmlTagBlock(commentHtml, 'div', 'comment_body') ??
    findFirstHtmlTagBlock(commentHtml, 'div', 'usertext-body');
  return bodyBlock ? htmlToMarkdown(bodyBlock.innerHtml) : '';
}

function parseHtmlCommentChildren(html: string): Array<{ kind: 't1'; data: Record<string, unknown> }> {
  const comments: Array<{ kind: 't1'; data: Record<string, unknown> }> = [];
  const tagPattern = /<div\b[^>]*>/gi;

  for (let match = tagPattern.exec(html); match; match = tagPattern.exec(html)) {
    const openTag = match[0];

    if (!hasHtmlClass(openTag, 'comment')) {
      continue;
    }

    const id = readHtmlCommentId(openTag);
    const commentBlock = id ? findHtmlTagBlockAt(html, 'div', match.index) : null;

    if (!id || !commentBlock) {
      continue;
    }

    const author = readHtmlCommentAuthor(openTag, commentBlock.innerHtml);
    const body = readHtmlCommentBody(commentBlock.innerHtml);
    const repliesBlock =
      findFirstHtmlTagBlock(commentBlock.innerHtml, 'blockquote', 'replies') ??
      findFirstHtmlTagBlock(commentBlock.innerHtml, 'div', 'child');
    const replyChildren = repliesBlock ? parseHtmlCommentChildren(repliesBlock.innerHtml) : [];

    if (body) {
      comments.push({
        kind: 't1',
        data: {
          id,
          name: `t1_${id}`,
          author,
          body,
          replies: replyChildren.length > 0
            ? {
                kind: 'Listing',
                data: {
                  after: null,
                  before: null,
                  children: replyChildren,
                },
              }
            : '',
        },
      });
    }

    tagPattern.lastIndex = commentBlock.end;
  }

  return comments;
}

function readHtmlCommentCount(html: string): number {
  const countMatch = html.match(/<[^>]+\bid=["']comment_count["'][^>]*>([\s\S]*?)<\/[^>]+>/i);
  const panestackTitle = findFirstHtmlTagBlock(html, 'div', 'panestack-title');
  const texts = [
    stripHtml(countMatch?.[1] ?? ''),
    panestackTitle ? stripHtml(panestackTitle.innerHtml) : '',
  ];

  for (const text of texts) {
    const valueMatch = text.match(/(?:all\s+)?([\d,.]+)\s*([km])?\s+comments?/i);

    if (!valueMatch) {
      continue;
    }

    const parsed = Number((valueMatch[1] ?? '').replace(/,/g, ''));
    const multiplier = valueMatch[2]?.toLowerCase() === 'm' ? 1_000_000 : valueMatch[2]?.toLowerCase() === 'k' ? 1_000 : 1;

    return Number.isFinite(parsed) ? Math.round(parsed * multiplier) : 0;
  }

  return 0;
}

function parseHtmlCommentsResponse(html: string, upstreamPath: string, sourceBase: string): unknown | null {
  const postId = inferCommentThreadId(upstreamPath);
  const scopedPostChild = parseOldRedditPostChildren(html, upstreamPath, sourceBase).find(
    (child) => child.data.id === postId,
  );
  const postChild =
    scopedPostChild ??
    parseHtmlPostLinks(html, upstreamPath, sourceBase).find((child) => child.data.id === postId);

  if (!postChild) {
    return null;
  }

  const comments = parseHtmlCommentChildren(html);
  const commentCount = readHtmlCommentCount(html);
  postChild.data.num_comments = Math.max(commentCount, comments.length, Number(postChild.data.num_comments) || 0);

  return [
    {
      kind: 'Listing',
      data: {
        after: null,
        before: null,
        children: [postChild],
      },
    },
    {
      kind: 'Listing',
      data: {
        after: null,
        before: null,
        children: comments,
      },
    },
  ];
}

export function parseOldRedditCommentsResponse(
  html: string,
  upstreamPath: string,
  sourceBase = 'https://old.reddit.com',
): unknown | null {
  return parseHtmlCommentsResponse(html, upstreamPath, sourceBase);
}

function parseHtmlDiscoveryListing(html: string, upstreamPath: string): unknown | null {
  const normalizedPath = upstreamPath.split('?')[0] || '/';
  const query = getSearchQuery(upstreamPath);

  if (normalizedPath === '/api/search_reddit_names.json') {
    const names = collectNamesFromHtml(html, /(?:href=["'][^"']*\/r\/|>\s*r\/)([A-Za-z0-9_]{2,21})/gi, query);
    return names.length > 0 ? { names: names.slice(0, 25) } : null;
  }

  if (normalizedPath === '/subreddits/search.json') {
    const names = collectNamesFromHtml(html, /(?:href=["'][^"']*\/r\/|>\s*r\/)([A-Za-z0-9_]{2,21})/gi, query);
    return names.length > 0 ? buildSubredditSearchPayload(names) : null;
  }

  if (normalizedPath === '/users/search.json') {
    const names = collectNamesFromHtml(html, /(?:href=["'][^"']*\/(?:u|user)\/|>\s*u\/)([A-Za-z0-9_-]{2,24})/gi, query);
    return names.length > 0 ? buildUserSearchPayload(names) : null;
  }

  return null;
}

function parseRssDiscoveryListing(xml: string, upstreamPath: string): unknown | null {
  const normalizedPath = upstreamPath.split('?')[0] || '/';
  const query = getSearchQuery(upstreamPath);

  if (normalizedPath === '/api/search_reddit_names.json' || normalizedPath === '/subreddits/search.json') {
    const names = collectNamesFromHtml(xml, /(?:href=["'][^"']*\/r\/|>\s*r\/|\/r\/)([A-Za-z0-9_]{2,21})/gi, query);
    const payload = normalizedPath === '/api/search_reddit_names.json'
      ? { names: names.slice(0, 25) }
      : buildSubredditSearchPayload(names);

    return names.length > 0 ? payload : null;
  }

  if (normalizedPath === '/users/search.json') {
    const names = collectNamesFromHtml(xml, /(?:href=["'][^"']*\/(?:u|user)\/|>\s*u\/|\/u\/|\/user\/)([A-Za-z0-9_-]{2,24})/gi, query);
    return names.length > 0 ? buildUserSearchPayload(names) : null;
  }

  return null;
}

function readXmlTag(xml: string, tag: string): string {
  const match = xml.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i'));
  return match ? decodeXmlEntities(match[1]).trim() : '';
}

function readXmlAttribute(xml: string, tag: string, attribute: string): string {
  const match = xml.match(new RegExp(`<${tag}[^>]*\\s${attribute}=["']([^"']+)["'][^>]*>`, 'i'));
  return match ? decodeXmlEntities(match[1]).trim() : '';
}

function readXmlAuthor(xml: string): string {
  const authorXml = readXmlTag(xml, 'author');
  return stripHtml(readXmlTag(authorXml, 'name') || authorXml);
}

function inferSubredditFromPath(upstreamPath: string): string {
  const match = upstreamPath.match(/^\/r\/([^/?]+)/i);
  return match ? decodeURIComponent(match[1]) : 'popular';
}

function inferUserFromPath(upstreamPath: string): string {
  const match = upstreamPath.match(/^\/user\/([^/?]+)/i);
  return match ? decodeURIComponent(match[1]) : '';
}

function inferSubredditFromPermalink(permalink: string, fallback: string): string {
  const match = permalink.match(/^\/r\/([^/]+)/i);
  return match ? decodeURIComponent(match[1]) : fallback;
}

function stableIdFromUrl(url: string, fallbackIndex: number): string {
  const commentMatch = url.match(/\/comments\/([^/]+)/i);

  if (commentMatch) {
    return commentMatch[1];
  }

  let hash = 0;

  for (let index = 0; index < url.length; index += 1) {
    hash = (hash * 31 + url.charCodeAt(index)) >>> 0;
  }

  return `rss_${hash.toString(36)}_${fallbackIndex}`;
}

function getRequestedAfter(upstreamPath: string): string {
  const [, rawQuery = ''] = upstreamPath.split('?');
  const params = new URLSearchParams(rawQuery);

  return (params.get('after') ?? '').trim();
}

function getChildName(child: { data?: { name?: unknown } }): string {
  const name = child.data?.name;
  return typeof name === 'string' ? name : '';
}

function getChildId(child: { data?: { id?: unknown } }): string {
  const id = child.data?.id;
  return typeof id === 'string' ? id : '';
}

function getPaginatedStartIndex(
  children: Array<{ data?: { id?: unknown; name?: unknown } }>,
  upstreamPath: string,
  isNativePagination = false,
): number | null {
  const after = getRequestedAfter(upstreamPath);

  if (!after) {
    return 0;
  }

  const normalizedAfter = after.toLowerCase();
  const normalizedAfterId = normalizedAfter.replace(/^t3_/, '');
  const afterIndex = children.findIndex((child) => {
    const name = getChildName(child).toLowerCase();
    const id = getChildId(child).toLowerCase();

    return name === normalizedAfter || id === normalizedAfterId;
  });

  if (afterIndex >= 0) {
    return afterIndex + 1;
  }

  return isNativePagination ? 0 : null;
}

function getSyntheticRssAfter(
  children: Array<{ data?: { id?: unknown; name?: unknown } }>,
  upstreamPath: string,
  pageSize: number,
  startIndex: number,
): string | null {
  if (isCommentThreadPath(upstreamPath) || children.length <= startIndex + pageSize) {
    return null;
  }

  const name = children[startIndex + pageSize - 1]?.data?.name;
  return typeof name === 'string' && name ? name : null;
}

function getHtmlListingNextAfter(html: string, upstreamPath: string, sourceBase: string): string | null {
  const requestedAfter = getRequestedAfter(upstreamPath).toLowerCase();

  for (const match of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const href = readHtmlAttribute(match[0], 'href');
    const url = normalizeUrlCandidate(href, sourceBase);

    if (!url) {
      continue;
    }

    try {
      const parsed = new URL(url);
      const after = (parsed.searchParams.get('after') ?? '').trim();

      if (!after || after.toLowerCase() === requestedAfter) {
        continue;
      }

      return after;
    } catch {
      // Ignore malformed links and keep scanning pagination anchors.
    }
  }

  return null;
}

function findRssSubmissionUrl(content: string, sourceBase: string): string {
  for (const match of content.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)) {
    const label = stripHtml(match[1] ?? '').replace(/[\[\]]/g, '').trim().toLowerCase();

    if (label !== 'link' && label !== 'source') {
      continue;
    }

    const openTag = match[0].match(/^<a\b[^>]*>/i)?.[0] ?? '';
    const url = normalizeUrlCandidate(readHtmlAttribute(openTag, 'href'), sourceBase);

    if (url) {
      return url;
    }
  }

  return '';
}

function parseRssPostChild(
  itemXml: string,
  upstreamPath: string,
  sourceBase: string,
  fallbackIndex: number,
): { kind: 't3'; data: Record<string, unknown> } {
  const subreddit = inferSubredditFromPath(upstreamPath);
  const user = inferUserFromPath(upstreamPath);
  const title = stripHtml(readXmlTag(itemXml, 'title')) || 'Untitled post';
  const link = readXmlAttribute(itemXml, 'link', 'href') || readXmlTag(itemXml, 'link') || readXmlTag(itemXml, 'guid');
  const author = normalizeUserName(readXmlAuthor(itemXml)) || user || '[unknown]';
  const content =
    readXmlTag(itemXml, 'content:encoded') ||
    readXmlTag(itemXml, 'content') ||
    readXmlTag(itemXml, 'summary') ||
    readXmlTag(itemXml, 'description');
  const enclosureUrl = normalizeUrlCandidate(
    readXmlAttribute(itemXml, 'enclosure', 'url') ||
      readXmlAttribute(itemXml, 'media:content', 'url') ||
      readXmlAttribute(itemXml, 'media:thumbnail', 'url'),
    sourceBase,
  );
  const created = Date.parse(readXmlTag(itemXml, 'pubDate') || readXmlTag(itemXml, 'updated') || readXmlTag(itemXml, 'published'));
  const normalizedLink = normalizeUrlCandidate(link, sourceBase);
  const declaredUrl = normalizeUrlCandidate(readXmlTag(itemXml, 'url'), sourceBase);
  const submissionUrl = declaredUrl || findRssSubmissionUrl(content, sourceBase);
  const fallbackStableId = stableIdFromUrl(link || title, fallbackIndex);
  const sourceUrls = firstDistinctUrl(
    [
      enclosureUrl,
      ...readHtmlAttributes(content, 'src'),
    ],
    sourceBase,
  );
  const hrefUrls = firstDistinctUrl(
    [
      ...readHtmlAttributes(content, 'href'),
      link,
    ],
    sourceBase,
  );
  const commentUrl = hrefUrls.find((url) => /\/comments\//i.test(getUrlPathname(url))) ?? '';
  const permalinkSource = commentUrl || normalizedLink || link;
  const permalink = (() => {
    try {
      return normalizePathname(new URL(permalinkSource).pathname);
    } catch {
      return link.startsWith('/') ? link : `/r/${subreddit}/comments/${fallbackStableId}`;
    }
  })();
  const id = postIdFromCommentsPath(permalink || commentUrl || normalizedLink || link) || fallbackStableId;
  const itemSubreddit = inferSubredditFromPermalink(permalink, subreddit);
  const contentUrls = firstDistinctUrl([...hrefUrls, ...sourceUrls], sourceBase);
  const preliminarySelftext = cleanRssSelfText(content, title, submissionUrl);
  const submissionIsNavigation = Boolean(
    submissionUrl &&
      (isSourceNavigationUrl(submissionUrl, sourceBase) ||
        isCommentPermalinkUrl(submissionUrl, permalink, id)),
  );
  const explicitMediaUrl = submissionIsNavigation ? '' : submissionUrl;
  const extractedImageUrl = sourceUrls.find(isLikelyImageUrl) ?? hrefUrls.find(isLikelyImageUrl) ?? '';
  const imageUrl = isLikelyImageUrl(explicitMediaUrl)
    ? explicitMediaUrl
    : preliminarySelftext
      ? ''
      : extractedImageUrl;
  const videoUrl = isKnownHostedVideoUrl(explicitMediaUrl)
    ? explicitMediaUrl
    : preliminarySelftext
      ? ''
      : hrefUrls.find(isKnownHostedVideoUrl) ?? sourceUrls.find(isKnownHostedVideoUrl) ?? '';
  const vRedditVideoId = getVRedditVideoId(videoUrl);
  const videoFallbackUrl = videoUrl.endsWith('.gifv')
    ? videoUrl.replace(/\.gifv$/i, '.mp4')
    : vRedditVideoId
      ? `https://v.redd.it/${vRedditVideoId}/HLSPlaylist.m3u8`
      : videoUrl;
  const videoHlsUrl = vRedditVideoId
    ? `https://v.redd.it/${vRedditVideoId}/HLSPlaylist.m3u8`
    : videoUrl.endsWith('.m3u8')
      ? videoUrl
      : undefined;
  const iframeEmbedUrl = findIframeEmbedUrl(content, sourceBase);
  const embed =
    buildKnownEmbed(explicitMediaUrl) ??
    (!preliminarySelftext ? hrefUrls.map(buildKnownEmbed).find((value) => value !== null) : null) ??
    (iframeEmbedUrl
      ? {
          provider: inferProviderName(iframeEmbedUrl),
          embedUrl: iframeEmbedUrl,
        }
      : null);
  const externalUrl = explicitMediaUrl && !isLikelyImageUrl(explicitMediaUrl) && !isKnownHostedVideoUrl(explicitMediaUrl)
    ? explicitMediaUrl
    : !preliminarySelftext
      ? hrefUrls.find((url) => !isSourceNavigationUrl(url, sourceBase) && !isLikelyImageUrl(url)) ??
        contentUrls.find((url) => !isSourceNavigationUrl(url, sourceBase) && !isLikelyImageUrl(url)) ??
        ''
      : '';
  const outboundUrl = videoUrl || externalUrl || imageUrl || normalizeUrlCandidate(link, sourceBase) || `https://www.reddit.com${permalink}`;
  const thumbnailUrl = imageUrl || extractedImageUrl || enclosureUrl;
  const selftext = cleanRssSelfText(content, title, outboundUrl);
  const domain = getUrlHostname(outboundUrl);
  const isGallery = /\/gallery\//i.test(getUrlPathname(explicitMediaUrl));
  const declaredSelf = /^(?:1|true|yes)$/i.test(readXmlTag(itemXml, 'is_self_link'));
  const isMediaPost = !declaredSelf && Boolean(imageUrl || videoUrl || embed || externalUrl || isGallery);
  const score = readOldRedditCompactNumber(readXmlTag(itemXml, 'score') || readXmlTag(itemXml, 'ups'));
  const numComments = readOldRedditCompactNumber(readXmlTag(itemXml, 'num_comments'));

  return {
    kind: 't3',
    data: {
      id,
      name: `t3_${id}`,
      title,
      author,
      subreddit: itemSubreddit,
      permalink,
      score,
      ups: score,
      num_comments: numComments,
      created_utc: Number.isFinite(created) ? Math.floor(created / 1000) : 0,
      selftext,
      over_18: /^(?:1|true|yes)$/i.test(readXmlTag(itemXml, 'over_18') || readXmlTag(itemXml, 'nsfw')),
      url: outboundUrl,
      url_overridden_by_dest: outboundUrl,
      domain,
      is_self: !isMediaPost,
      post_hint: isGallery
        ? 'gallery'
        : videoUrl
          ? 'hosted:video'
          : embed
            ? 'rich:video'
            : imageUrl
              ? 'image'
              : externalUrl
                ? 'link'
                : undefined,
      thumbnail: thumbnailUrl || undefined,
      media: embed
        ? {
            oembed: {
              provider_name: embed.provider,
              thumbnail_url: thumbnailUrl || undefined,
              html: `<iframe src="${embed.embedUrl}" allowfullscreen></iframe>`,
            },
          }
        : videoUrl
          ? {
              reddit_video: {
                fallback_url: videoFallbackUrl,
                hls_url: videoHlsUrl,
              },
            }
          : null,
      secure_media: embed
        ? {
            oembed: {
              provider_name: embed.provider,
              thumbnail_url: thumbnailUrl || undefined,
              html: `<iframe src="${embed.embedUrl}" allowfullscreen></iframe>`,
            },
          }
        : videoUrl
          ? {
              reddit_video: {
                fallback_url: videoFallbackUrl,
                hls_url: videoHlsUrl,
              },
            }
          : null,
      preview: thumbnailUrl
        ? {
            images: [
              {
                source: {
                  url: thumbnailUrl,
                },
              },
            ],
          }
        : undefined,
    },
  };
}

function parseRssCommentId(link: string, postId: string): string | null {
  const escapedPostId = postId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  try {
    const path = new URL(link).pathname;
    return path.match(new RegExp(`/comments/${escapedPostId}/[^/]+/([^/?#]+)`, 'i'))?.[1] ?? null;
  } catch {
    return link.match(new RegExp(`/comments/${escapedPostId}/[^/]+/([^/?#]+)`, 'i'))?.[1] ?? null;
  }
}

function readRssCommentAuthor(itemXml: string): string {
  const author = normalizeUserName(readXmlAuthor(itemXml));

  if (author) {
    return author;
  }

  const title = stripHtml(readXmlTag(itemXml, 'title'));
  return title.match(/^\/?u\/([A-Za-z0-9_-]+)/i)?.[1] ?? '[unknown]';
}

function readRssCommentBody(itemXml: string): string {
  const content =
    readXmlTag(itemXml, 'content:encoded') ||
    readXmlTag(itemXml, 'content') ||
    readXmlTag(itemXml, 'summary') ||
    readXmlTag(itemXml, 'description');

  return htmlToMarkdown(content);
}

export function parseRssCommentsResponse(xml: string, upstreamPath: string, sourceBase = 'https://www.reddit.com'): unknown | null {
  const items = [...xml.matchAll(/<(item|entry)\b[^>]*>([\s\S]*?)<\/\1>/gi)];
  const postId = inferCommentThreadId(upstreamPath);

  if (items.length === 0 || !postId) {
    return null;
  }

  const postIndex = items.findIndex((item, index) => {
    const itemXml = item[2];
    const link = readXmlAttribute(itemXml, 'link', 'href') || readXmlTag(itemXml, 'link') || readXmlTag(itemXml, 'guid');

    return stableIdFromUrl(link || readXmlTag(itemXml, 'title'), index) === postId && !parseRssCommentId(link, postId);
  });
  const resolvedPostIndex = postIndex >= 0 ? postIndex : 0;
  const postChild = parseRssPostChild(items[resolvedPostIndex][2], upstreamPath, sourceBase, resolvedPostIndex);
  const comments = items
    .map((item, index) => {
      if (index === resolvedPostIndex) {
        return null;
      }

      const itemXml = item[2];
      const link = readXmlAttribute(itemXml, 'link', 'href') || readXmlTag(itemXml, 'link') || readXmlTag(itemXml, 'guid');
      const id = parseRssCommentId(link, postId);
      const body = readRssCommentBody(itemXml);

      if (!id || !body) {
        return null;
      }

      return {
        kind: 't1',
        data: {
          id,
          author: readRssCommentAuthor(itemXml),
          body,
          replies: '',
        },
      };
    })
    .filter((item): item is { kind: 't1'; data: { id: string; author: string; body: string; replies: '' } } => item !== null);

  postChild.data.num_comments = Math.max(Number(postChild.data.num_comments) || 0, comments.length);

  return [
    {
      kind: 'Listing',
      data: {
        after: null,
        before: null,
        children: [postChild],
      },
    },
    {
      kind: 'Listing',
      data: {
        after: null,
        before: null,
        children: comments,
      },
    },
  ];
}

export function parseRssListing(xml: string, upstreamPath: string, sourceBase = 'https://www.reddit.com'): unknown | null {
  const items = [...xml.matchAll(/<(item|entry)\b[^>]*>([\s\S]*?)<\/\1>/gi)];

  if (items.length === 0) {
    return null;
  }

  const pageSize = Math.min(getRequestedListingLimit(upstreamPath), 25);
  const allChildren = items.map((item, index) => parseRssPostChild(item[2], upstreamPath, sourceBase, index));
  const startIndex = getPaginatedStartIndex(allChildren, upstreamPath, false);

  if (startIndex === null) {
    return null;
  }

  const children = allChildren.slice(startIndex, startIndex + pageSize);

  return {
    kind: 'Listing',
    data: {
      after: getSyntheticRssAfter(allChildren, upstreamPath, pageSize, startIndex),
      before: null,
      children,
    },
  };
}

async function getPublicInstanceUrls(
  env: RedditProxyEnv | undefined,
  options: RedditProxyOptions,
  signal?: AbortSignal,
): Promise<string[]> {
  const now = Date.now();

  if (publicInstanceCache && publicInstanceCache.expiresAt > now) {
    return publicInstanceCache.urls;
  }

  const urls: string[] = [];
  const seen = new Set<string>();
  const configuredInstances = (env?.REDDIT_PUBLIC_INSTANCE_BASES ?? '')
    .split(',')
    .map((base) => base.trim())
    .filter(Boolean);

  for (const base of [...configuredInstances, ...STATIC_PUBLIC_INSTANCES]) {
    addInstanceUrl(urls, seen, base);
  }

  if (publicInstanceDiscoveryEnabled(env)) {
    for (const sourceUrl of PUBLIC_INSTANCE_LIST_URLS) {
      try {
        const response = await fetchWithTimeout(
          sourceUrl,
          {
            headers: {
              Accept: 'application/json',
              'User-Agent': getProxyUserAgent(env, options),
            },
          },
          1500,
          signal,
        );

        if (!response.ok || !isJsonContentType(response.headers.get('content-type'))) {
          continue;
        }

        collectHttpsUrls(await response.json(), urls, seen);
      } catch {
        // Configured/static instances remain available if a list endpoint is stale or blocked.
      }
    }
  }

  publicInstanceCache = {
    urls,
    expiresAt: now + 10 * 60 * 1000,
  };

  return urls;
}

function isPublicPostPath(upstreamPath: string): boolean {
  const normalizedPath = upstreamPath.split('?')[0] || '/';

  if (!normalizedPath.endsWith('.json')) {
    return false;
  }

  return normalizedPath.startsWith('/r/') || normalizedPath.startsWith('/user/') || normalizedPath === '/search.json';
}

function isPublicFallbackPath(upstreamPath: string): boolean {
  return isPublicPostPath(upstreamPath) || isPublicDiscoveryPath(upstreamPath);
}

function isCompatibleRedditPayload(payload: unknown, upstreamPath: string): boolean {
  const normalizedPath = upstreamPath.split('?')[0] || '/';

  if (normalizedPath === '/api/search_reddit_names.json') {
    return (
      typeof payload === 'object' &&
      payload !== null &&
      Array.isArray((payload as { names?: unknown[] }).names)
    );
  }

  if (normalizedPath.includes('/comments/')) {
    return (
      Array.isArray(payload) &&
      typeof payload[0] === 'object' &&
      payload[0] !== null &&
      Array.isArray((payload[0] as { data?: { children?: unknown[] } }).data?.children)
    );
  }

  return (
    typeof payload === 'object' &&
    payload !== null &&
    (payload as { kind?: unknown }).kind === 'Listing' &&
    Array.isArray((payload as { data?: { children?: unknown[] } }).data?.children)
  );
}

function getStringField(data: Record<string, unknown>, key: string): string {
  const value = data[key];
  return typeof value === 'string' ? value.trim() : '';
}

function isNonEmptyRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && Object.keys(value).length > 0;
}

function isUsableMediaUrl(value: unknown): value is string {
  return typeof value === 'string' && /^https?:\/\//i.test(value.trim());
}

function hasUsableMediaSource(value: unknown): boolean {
  if (!isNonEmptyRecord(value)) {
    return false;
  }

  return MEDIA_SOURCE_URL_FIELDS.some((key) => isUsableMediaUrl(value[key]));
}

function hasRenderableMediaObject(value: unknown): boolean {
  if (!isNonEmptyRecord(value)) {
    return false;
  }

  const redditVideo = value.reddit_video;

  if (
    isNonEmptyRecord(redditVideo) &&
    [redditVideo.fallback_url, redditVideo.hls_url, redditVideo.dash_url].some(isUsableMediaUrl)
  ) {
    return true;
  }

  const oembed = value.oembed;
  return isNonEmptyRecord(oembed) && Boolean(getStringField(oembed, 'html'));
}

function hasClientPlayableMediaObject(value: unknown): boolean {
  if (!isNonEmptyRecord(value)) return false;
  const redditVideo = value.reddit_video;
  if (isNonEmptyRecord(redditVideo) && [redditVideo.fallback_url, redditVideo.hls_url].some(isUsableMediaUrl)) {
    return true;
  }
  const oembed = value.oembed;
  return isNonEmptyRecord(oembed) && Boolean(getStringField(oembed, 'html'));
}

function hasRenderableEmbedObject(value: unknown): boolean {
  return isNonEmptyRecord(value) && Boolean(getStringField(value, 'content'));
}

function somePostTree(
  data: Record<string, unknown>,
  predicate: (candidate: Record<string, unknown>) => boolean,
  depth = 0,
  seen = new Set<Record<string, unknown>>(),
): boolean {
  if (depth > CROSSPOST_MEDIA_MAX_DEPTH || seen.has(data)) {
    return false;
  }

  seen.add(data);

  if (predicate(data)) {
    return true;
  }

  if (depth === CROSSPOST_MEDIA_MAX_DEPTH || !Array.isArray(data.crosspost_parent_list)) {
    return false;
  }

  return data.crosspost_parent_list
    .slice(0, CROSSPOST_MEDIA_MAX_ITEMS)
    .some((crosspost) =>
      isNonEmptyRecord(crosspost) && somePostTree(crosspost, predicate, depth + 1, seen),
    );
}

function isUsableThumbnail(value: unknown): boolean {
  if (typeof value !== 'string') {
    return false;
  }

  const normalized = value.trim().toLowerCase();
  return /^https?:\/\//i.test(normalized) && !['default', 'self', 'nsfw', 'spoiler', 'image'].includes(normalized);
}

function isCommentPermalinkUrl(url: string, permalink: string, id: string): boolean {
  const normalizedId = id.toLowerCase();
  const normalizedPermalink = permalink.replace(/\/+$/g, '').toLowerCase();
  const pathname = (() => {
    try {
      return new URL(url).pathname;
    } catch {
      return url;
    }
  })().replace(/\/+$/g, '').toLowerCase();

  return (
    Boolean(normalizedId && pathname.includes(`/comments/${normalizedId}`)) ||
    Boolean(normalizedPermalink && pathname.startsWith(normalizedPermalink))
  );
}

function hasDirectRenderablePostData(data: Record<string, unknown>): boolean {
  if (getStringField(data, 'selftext') || isNonEmptyRecord(data.poll_data)) {
    return true;
  }

  if (
    hasGalleryMedia(data) ||
    hasPreviewMedia(data) ||
    hasRenderableMediaObject(data.media) ||
    hasRenderableMediaObject(data.secure_media) ||
    hasRenderableEmbedObject(data.media_embed) ||
    hasRenderableEmbedObject(data.secure_media_embed)
  ) {
    return true;
  }

  if (isUsableThumbnail(data.thumbnail)) {
    return true;
  }

  const outboundUrl = getStringField(data, 'url_overridden_by_dest') || getStringField(data, 'url');

  if (!outboundUrl) {
    return false;
  }

  return !isRedditNavigationUrl(outboundUrl) && !isCommentPermalinkUrl(
    outboundUrl,
    getStringField(data, 'permalink'),
    getStringField(data, 'id'),
  );
}

function hasRenderablePostData(data: Record<string, unknown>): boolean {
  return somePostTree(data, hasDirectRenderablePostData);
}

function hasRenderablePostPayload(payload: unknown, upstreamPath: string): boolean {
  if (isCommentThreadPath(upstreamPath)) {
    if (!Array.isArray(payload)) {
      return false;
    }

    const postHasContent = listingChildren(payload[0]).some((child) =>
      child.data ? hasRenderablePostData(child.data) : false,
    );
    const commentsHaveContent = listingChildren(payload[1]).some((child) => getStringField(child.data ?? {}, 'body'));

    return postHasContent || commentsHaveContent;
  }

  return listingChildren(payload).some((child) => child.data ? hasRenderablePostData(child.data) : false);
}

function hasPreviewVideoMedia(data: Record<string, unknown>): boolean {
  return Boolean(
    isNonEmptyRecord(data.preview) &&
    isNonEmptyRecord(data.preview.reddit_video_preview) &&
    [
      data.preview.reddit_video_preview.fallback_url,
      data.preview.reddit_video_preview.hls_url,
    ].some(isUsableMediaUrl),
  );
}

function hasPreviewMedia(data: Record<string, unknown>): boolean {
  if (!isNonEmptyRecord(data.preview)) {
    return false;
  }

  if (hasPreviewVideoMedia(data)) {
    return true;
  }

  if (!Array.isArray(data.preview.images)) {
    return false;
  }

  return data.preview.images.some((image) => {
    if (!isNonEmptyRecord(image)) {
      return false;
    }

    if (hasUsableMediaSource(image.source)) {
      return true;
    }

    if (Array.isArray(image.resolutions) && image.resolutions.some(hasUsableMediaSource)) {
      return true;
    }

    if (!isNonEmptyRecord(image.variants)) {
      return false;
    }

    return Object.values(image.variants).some(
      (variant) => isNonEmptyRecord(variant) && hasUsableMediaSource(variant.source),
    );
  });
}

function hasGalleryMedia(data: Record<string, unknown>): boolean {
  if (
    data.is_gallery !== true ||
    !isNonEmptyRecord(data.gallery_data) ||
    !Array.isArray(data.gallery_data.items) ||
    data.gallery_data.items.length === 0 ||
    !isNonEmptyRecord(data.media_metadata)
  ) {
    return false;
  }

  return data.gallery_data.items.some((item) => {
    if (!isNonEmptyRecord(item)) {
      return false;
    }

    const mediaId = getStringField(item, 'media_id');
    const metadata = mediaId ? (data.media_metadata as Record<string, unknown>)[mediaId] : null;

    if (!isNonEmptyRecord(metadata)) {
      return false;
    }

    return (
      hasUsableMediaSource(metadata) ||
      hasUsableMediaSource(metadata.s) ||
      (Array.isArray(metadata.p) && metadata.p.some(hasUsableMediaSource))
    );
  });
}

function hasDirectPlayableMediaFields(data: Record<string, unknown>): boolean {
  if (
    hasGalleryMedia(data) ||
    hasPreviewVideoMedia(data) ||
    hasClientPlayableMediaObject(data.media) ||
    hasClientPlayableMediaObject(data.secure_media) ||
    hasRenderableEmbedObject(data.media_embed) ||
    hasRenderableEmbedObject(data.secure_media_embed)
  ) {
    return true;
  }

  const outboundUrl = getStringField(data, 'url_overridden_by_dest') || getStringField(data, 'url');
  return Boolean(outboundUrl && (isLikelyImageUrl(outboundUrl) || isKnownHostedVideoUrl(outboundUrl)));
}

function hasPlayableMediaFields(data: Record<string, unknown>): boolean {
  return somePostTree(data, hasDirectPlayableMediaFields);
}

function needsCommentThreadMediaEnrichment(data: Record<string, unknown>): boolean {
  if (hasPlayableMediaFields(data) || data.is_self === true || getStringField(data, 'selftext')) {
    return false;
  }

  const postHint = getStringField(data, 'post_hint');
  return Boolean(
    data.is_video ||
      data.is_gallery ||
      postHint === 'gallery' ||
      postHint === 'hosted:video' ||
      postHint === 'image' ||
      postHint === 'rich:video',
  );
}

function hasDirectUsableMediaFields(data: Record<string, unknown>): boolean {
  if (
    hasGalleryMedia(data) ||
    hasPreviewMedia(data) ||
    hasRenderableMediaObject(data.media) ||
    hasRenderableMediaObject(data.secure_media) ||
    hasRenderableEmbedObject(data.media_embed) ||
    hasRenderableEmbedObject(data.secure_media_embed) ||
    isUsableThumbnail(data.thumbnail)
  ) {
    return true;
  }

  const outboundUrl = getStringField(data, 'url_overridden_by_dest') || getStringField(data, 'url');
  return Boolean(outboundUrl && isLikelyImageUrl(outboundUrl));
}

function hasUsableMediaFields(data: Record<string, unknown>): boolean {
  return somePostTree(data, hasDirectUsableMediaFields);
}

function scoreCommentThreadPayload(payload: unknown): number {
  if (!Array.isArray(payload)) {
    return 0;
  }

  const postData = listingChildren(payload[0])[0]?.data;

  if (!postData) {
    return 0;
  }

  let score = 0;

  if (somePostTree(postData, hasGalleryMedia)) {
    score += 120;
  }

  if (somePostTree(postData, hasPreviewMedia)) {
    score += 20;
  }

  if (
    somePostTree(
      postData,
      (candidate) =>
        hasRenderableMediaObject(candidate.media) ||
        hasRenderableMediaObject(candidate.secure_media) ||
        hasPreviewVideoMedia(candidate) ||
        hasRenderableEmbedObject(candidate.media_embed) ||
        hasRenderableEmbedObject(candidate.secure_media_embed),
    )
  ) {
    score += 100;
  }

  if (isUsableThumbnail(postData.thumbnail)) {
    score += 10;
  }

  const postHint = getStringField(postData, 'post_hint');

  if (postHint && postHint !== 'link') {
    score += 20;
  }

  const outboundUrl = getStringField(postData, 'url_overridden_by_dest') || getStringField(postData, 'url');

  if (
    outboundUrl &&
    !isRedditNavigationUrl(outboundUrl) &&
    !isCommentPermalinkUrl(outboundUrl, getStringField(postData, 'permalink'), getStringField(postData, 'id'))
  ) {
    score += 60;

    if (!isRedditMediaHost(getUrlHostname(outboundUrl))) {
      score += 15;
    }
  }

  if (listingChildren(payload[1]).some((child) => getStringField(child.data ?? {}, 'body'))) {
    score += 5;
  }

  return score;
}

function getPayloadQualityScore(payload: unknown, upstreamPath: string): number {
  return isCommentThreadPath(upstreamPath) ? scoreCommentThreadPayload(payload) : 0;
}

function getCommentThreadPostData(payload: unknown): Record<string, unknown> | null {
  if (!Array.isArray(payload)) {
    return null;
  }

  return listingChildren(payload[0])[0]?.data ?? null;
}

function getRedlibDetailPath(data: Record<string, unknown>): string {
  for (const value of [getStringField(data, 'permalink'), getStringField(data, 'url')]) {
    if (!value) {
      continue;
    }

    const path = toPathname(normalizeUrlCandidate(value, 'https://www.reddit.com'));

    if (/\/comments\//i.test(path)) {
      return path;
    }
  }

  const id = getStringField(data, 'id');
  const subreddit = normalizeCommunityName(getStringField(data, 'subreddit'));

  return id && subreddit && !subreddit.includes('/') ? `/r/${subreddit}/comments/${id}/` : '';
}

function isDetailOnlyListingStub(data: Record<string, unknown>, postHint: string): boolean {
  if (!getRedlibDetailPath(data) || getStringField(data, 'selftext')) {
    return false;
  }

  if (postHint && postHint !== 'link') {
    return false;
  }

  const outboundUrl = getStringField(data, 'url_overridden_by_dest') || getStringField(data, 'url');

  return (
    !outboundUrl ||
    isRedditNavigationUrl(outboundUrl) ||
    isCommentPermalinkUrl(outboundUrl, getStringField(data, 'permalink'), getStringField(data, 'id'))
  );
}

const REDLIB_MEDIA_FIELDS = [
  'preview',
  'thumbnail',
  'gallery_data',
  'media_metadata',
  'media',
  'secure_media',
  'post_hint',
  'is_gallery',
  'is_video',
  'url',
  'url_overridden_by_dest',
  'domain',
  'is_self',
] as const;

function mergeRedlibMediaFields(target: Record<string, unknown>, source: Record<string, unknown>): void {
  if (!hasUsableMediaFields(source)) {
    return;
  }

  for (const key of REDLIB_MEDIA_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(source, key)) {
      target[key] = source[key];
    }
  }
}

async function runWithConcurrency<T>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  let nextIndex = 0;
  const workerCount = Math.min(concurrency, items.length);

  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (nextIndex < items.length) {
        const item = items[nextIndex];
        nextIndex += 1;
        await worker(item);
      }
    }),
  );
}

async function fetchRedlibDetailMediaData(
  base: string,
  detailPath: string,
  env: RedditProxyEnv | undefined,
  options: RedditProxyOptions,
  mediaPref: MediaPref,
  signal?: AbortSignal,
): Promise<Record<string, unknown> | null> {
  const response = await fetchWithTimeout(
    `${base}${detailPath}`,
    {
      headers: getPublicInstanceRequestHeaders(base, 'html', env, options),
    },
    REDLIB_DETAIL_ENRICH_TIMEOUT_MS,
    signal,
  );

  if (!response.ok) {
    return null;
  }

  const body = await response.text();

  if (isInstanceChallenge(body) || !looksRedlibHtml(body)) {
    return null;
  }

  const detailPayload = parseRedlibCommentsResponse(body, detailPath, base, mediaPref);
  const detailData = listingChildren(Array.isArray(detailPayload) ? detailPayload[0] : null)[0]?.data;

  return detailData && hasUsableMediaFields(detailData) ? detailData : null;
}

async function enrichCommentThreadMediaFromRedlib(
  payload: unknown,
  base: string,
  upstreamPath: string,
  env: RedditProxyEnv | undefined,
  options: RedditProxyOptions,
  mediaPref: MediaPref,
  signal?: AbortSignal,
): Promise<unknown> {
  const postData = getCommentThreadPostData(payload);

  if (!postData || !needsCommentThreadMediaEnrichment(postData)) {
    return payload;
  }

  const detailPath = buildPublicHtmlPath(upstreamPath);

  if (!detailPath) {
    return payload;
  }

  try {
    const detailData = await fetchRedlibDetailMediaData(base, detailPath, env, options, mediaPref, signal);

    if (detailData) {
      mergeRedlibMediaFields(postData, detailData);
    }
  } catch {
    // Keep the original payload when Redlib detail enrichment fails.
  }

  return payload;
}

async function enrichCommentThreadMediaFromOldReddit(
  payload: unknown,
  upstreamPath: string,
  env: RedditProxyEnv | undefined,
  options: RedditProxyOptions,
  signal?: AbortSignal,
): Promise<unknown> {
  const postData = getCommentThreadPostData(payload);

  if (!postData || !needsCommentThreadMediaEnrichment(postData)) {
    return payload;
  }

  const detailPath = buildPublicHtmlPath(upstreamPath);

  if (!detailPath) {
    return payload;
  }

  if (isRedditHtmlCoolingDown() || isRedditOwnedCoolingDown()) {
    return payload;
  }

  try {
    await paceRedditOwnedRequest(`https://old.reddit.com${detailPath}`, signal);

    const response = await fetchWithTimeout(
      `https://old.reddit.com${detailPath}`,
      {
        headers: {
          Accept: getPublicInstanceAccept('html'),
          'User-Agent': PUBLIC_INSTANCE_BROWSER_USER_AGENT,
        },
      },
      OLD_REDDIT_DETAIL_ENRICH_TIMEOUT_MS,
      signal,
    );

    if (!response.ok) {
      return payload;
    }

    const body = await response.text();

    if (isInstanceChallenge(body)) {
      return payload;
    }

    const postId = inferCommentThreadId(upstreamPath);
    const scopedDetail = parseOldRedditPostChildren(body, upstreamPath, 'https://old.reddit.com').find(
      (child) => child.data.id === postId,
    )?.data;

    if (scopedDetail) {
      mergeRedlibMediaFields(postData, scopedDetail);
    }
  } catch {
    // Keep the original fallback payload when old Reddit media enrichment fails.
  }

  return payload;
}

async function enrichRedlibListingMedia(
  payload: unknown,
  base: string,
  upstreamPath: string,
  env: RedditProxyEnv | undefined,
  options: RedditProxyOptions,
  mediaPref: MediaPref,
  signal?: AbortSignal,
): Promise<unknown> {
  if (isCommentThreadPath(upstreamPath) || isPublicDiscoveryPath(upstreamPath)) {
    return payload;
  }

  const targets = listingChildren(payload)
    .filter((child): child is { kind?: string; data: Record<string, unknown> } =>
      Boolean(child.data && needsRedlibDetailMediaEnrichment(child.data)),
    )
    .map((child) => ({ child, detailPath: getRedlibDetailPath(child.data) }))
    .filter((item) => item.detailPath)
    .slice(0, REDLIB_LISTING_DETAIL_ENRICH_MAX_ITEMS);

  if (targets.length === 0) {
    return payload;
  }

  await runWithConcurrency(targets, REDLIB_DETAIL_ENRICH_CONCURRENCY, async ({ child, detailPath }) => {
    try {
      const detailData = await fetchRedlibDetailMediaData(base, detailPath, env, options, mediaPref, signal);

      if (detailData) {
        mergeRedlibMediaFields(child.data, detailData);
      }
    } catch {
      // Detail enrichment is opportunistic; keep the original listing child on failure.
    }
  });

  return payload;
}

function getPublicInstanceAccept(method: PublicInstanceRequest['method']): string {
  if (method === 'json') {
    return 'application/json';
  }

  if (method === 'rss') {
    return 'application/rss+xml, application/atom+xml, application/xml, text/xml';
  }

  return 'text/html, application/xhtml+xml';
}

function getPublicInstanceRequestHeaders(
  base: string,
  method: PublicInstanceRequest['method'],
  env: RedditProxyEnv | undefined,
  options: RedditProxyOptions,
): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: getPublicInstanceAccept(method),
    'User-Agent': method === 'html' ? PUBLIC_INSTANCE_BROWSER_USER_AGENT : getProxyUserAgent(env, options),
  };

  if (method === 'html' && !isTedditInstance(base) && !isTrodditInstance(base)) {
    headers.Cookie = 'use_hls=on';
  }

  return headers;
}

function needsRedlibDetailMediaEnrichment(data: Record<string, unknown>): boolean {
  const postHint = getStringField(data, 'post_hint');

  if (postHint === 'gallery' && !hasGalleryMedia(data)) {
    return true;
  }

  if (hasPlayableMediaFields(data)) {
    return false;
  }

  return Boolean(
    data.is_video ||
      postHint === 'hosted:video' ||
      isDetailOnlyListingStub(data, postHint),
  );
}

function getPublicInstanceTimeoutMs(request: PublicInstanceRequest, upstreamPath: string): number {
  if (!isCommentThreadPath(upstreamPath)) {
    return 1500;
  }

  return request.method === 'html' ? 3000 : 2200;
}

function getOldRedditHtmlFallbackTimeoutMs(upstreamPath: string): number {
  return isCommentThreadPath(upstreamPath) ? 4000 : OLD_REDDIT_HTML_FALLBACK_TIMEOUT_MS;
}

function parsePublicInstancePayload(
  body: string,
  contentType: string | null,
  request: PublicInstanceRequest,
  base: string,
  upstreamPath: string,
  mediaPref: MediaPref,
): unknown | null {
  if (isInstanceChallenge(body)) {
    return null;
  }

  const looksJson = request.method === 'json' || isJsonContentType(contentType) || /^[\s\r\n]*[\[{]/.test(body);
  const looksRss =
    request.method === 'rss' ||
    (contentType ?? '').toLowerCase().includes('rss') ||
    (contentType ?? '').toLowerCase().includes('atom') ||
    /<rss\b|<feed\b|<item\b/i.test(body);
  const looksHtml = request.method === 'html' || (contentType ?? '').toLowerCase().includes('html') || /<html\b|<a\s/i.test(body);
  const looksRedlib = looksHtml && looksRedlibHtml(body);

  if (looksJson) {
    return normalizePublicInstancePayload(JSON.parse(body), upstreamPath);
  }

  if (isPublicDiscoveryPath(upstreamPath)) {
    if (looksRss) {
      return parseRssDiscoveryListing(body, upstreamPath);
    }

    return looksHtml ? parseHtmlDiscoveryListing(body, upstreamPath) : null;
  }

  if (isCommentThreadPath(upstreamPath)) {
    if (looksRedlib) {
      const redlibPayload = parseRedlibCommentsResponse(body, upstreamPath, base, mediaPref);

      if (hasRenderablePostPayload(redlibPayload, upstreamPath)) {
        return redlibPayload;
      }
    }

    if (looksRss) {
      return parseRssCommentsResponse(body, upstreamPath, base);
    }

    if (looksHtml) {
      const htmlPayload = parseHtmlCommentsResponse(body, upstreamPath, base);
      return hasRenderablePostPayload(htmlPayload, upstreamPath) ? htmlPayload : null;
    }

    return null;
  }

  if (looksRedlib) {
    const redlibPayload = normalizePublicInstancePayload(parseRedlibListing(body, upstreamPath, base, mediaPref), upstreamPath);
    return redlibPayload;
  }

  if (looksRss) {
    return normalizePublicInstancePayload(parseRssListing(body, upstreamPath, base), upstreamPath);
  }

  if (looksHtml) {
    const htmlPayload = normalizePublicInstancePayload(parseHtmlListing(body, upstreamPath, base), upstreamPath);
    return hasRenderablePostPayload(htmlPayload, upstreamPath) ? htmlPayload : null;
  }

  return null;
}

async function fetchFromPublicInstance(
  base: string,
  upstreamPath: string,
  env: RedditProxyEnv | undefined,
  options: RedditProxyOptions,
  mediaPref: MediaPref,
  signal?: AbortSignal,
): Promise<Response | null> {
  // Eddrit now sits behind an Anubis proof-of-work wall; requests only return a challenge
  // page, so skip it entirely to avoid wasted latency.
  if (isEddritInstance(base)) {
    return null;
  }

  const requests = buildPublicInstanceRequests(base, upstreamPath);

  for (const request of requests) {
    try {
      const response = await fetchWithTimeout(
        `${base}${request.path}`,
        {
          headers: getPublicInstanceRequestHeaders(base, request.method, env, options),
        },
        getPublicInstanceTimeoutMs(request, upstreamPath),
        signal,
      );

      if (!response.ok) {
        continue;
      }

      const body = await response.text();
      let normalizedPayload = parsePublicInstancePayload(
        body,
        response.headers.get('content-type'),
        request,
        base,
        upstreamPath,
        mediaPref,
      );

      if (isCommentThreadPath(upstreamPath)) {
        if (request.method === 'html' && looksRedlibHtml(body)) {
          normalizedPayload = await enrichCommentThreadMediaFromRedlib(
            normalizedPayload,
            base,
            upstreamPath,
            env,
            options,
            mediaPref,
            signal,
          );
        }

        normalizedPayload = await enrichCommentThreadMediaFromOldReddit(normalizedPayload, upstreamPath, env, options, signal);
      }

      if (
        supportsRedlibDetailHtml(base) &&
        (request.method === 'rss' || (request.method === 'html' && looksRedlibHtml(body))) &&
        !isCommentThreadPath(upstreamPath) &&
        !isPublicDiscoveryPath(upstreamPath)
      ) {
        normalizedPayload = await enrichRedlibListingMedia(normalizedPayload, base, upstreamPath, env, options, mediaPref, signal);
      }

      if (!isPublicDiscoveryPath(upstreamPath) && !hasRenderablePostPayload(normalizedPayload, upstreamPath)) {
        continue;
      }

      if (!isCompatibleRedditPayload(normalizedPayload, upstreamPath)) {
        continue;
      }

      const finalPayload = applyMediaSourcePreference(normalizedPayload, base, mediaPref);
      const normalizedBody = JSON.stringify(finalPayload);
      const quality = getPayloadQualityScore(finalPayload, upstreamPath);

      return new Response(normalizedBody, {
        status: 200,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': SUCCESS_CACHE_CONTROL,
          'X-RedAlt-Fallback': 'public-instance',
          'X-RedAlt-Instance': base,
          'X-RedAlt-Instance-Method': request.method,
          'X-RedAlt-Payload-Quality': String(quality),
        },
      });
    } catch {
      // Try the next supported access method for this instance.
    }
  }

  return null;
}

async function fetchViaOldRedditHtml(
  upstreamPath: string,
  env: RedditProxyEnv | undefined,
  options: RedditProxyOptions,
  mediaPref: MediaPref,
  signal?: AbortSignal,
): Promise<Response | null> {
  const htmlPath = buildPublicHtmlPath(upstreamPath);

  if (!htmlPath) {
    return null;
  }

  if (isRedditHtmlCoolingDown() || isRedditOwnedCoolingDown()) {
    return null;
  }

  const request: PublicInstanceRequest = {
    method: 'html',
    path: htmlPath,
  };

  try {
    await paceRedditOwnedRequest(`https://old.reddit.com${htmlPath}`, signal);

    const response = await fetchWithTimeout(
      `https://old.reddit.com${htmlPath}`,
      {
        headers: {
          Accept: getPublicInstanceAccept('html'),
          'User-Agent': PUBLIC_INSTANCE_BROWSER_USER_AGENT,
        },
      },
      getOldRedditHtmlFallbackTimeoutMs(upstreamPath),
      signal,
    );

    if (!response.ok) {
      const debugBody = envValue(env, 'REDDIT_PROXY_DEBUG') === 'true' ? (await response.clone().text()).slice(0, 120).replace(/\s+/g, ' ') : '';
      proxyDebugLog(env, `old.reddit ${htmlPath} -> status ${response.status} ${debugBody}`);

      // old.reddit HTML has its own WAF/anti-bot gate; it can reject this
      // request while the RSS endpoint still works. Remember the HTML block
      // separately and let the caller try RSS before giving up.
      if (response.status === 429) {
        markRedditHtmlBlock();
        return rateLimitedResponse(response);
      }

      if (response.status === 403 || response.status === 451) {
        markRedditHtmlBlock();
        return redditOwnedBlockedResponse();
      }

      return null;
    }

    const body = await response.text();
    proxyDebugLog(env, `old.reddit ${htmlPath} -> ${response.status} ${body.length}b`);
    let normalizedPayload = parsePublicInstancePayload(
      body,
      response.headers.get('content-type'),
      request,
      'https://old.reddit.com',
      upstreamPath,
      mediaPref,
    );
    proxyDebugLog(env, `old.reddit ${htmlPath} parsed -> ${normalizedPayload === null ? 'null' : JSON.stringify(normalizedPayload).length + 'b json'}`);

    // Note: unlike public-instance payloads, this payload was already parsed
    // from the old.reddit comments page, so the old.reddit "enrichment" step
    // is deliberately skipped — it would re-fetch the same page and double
    // upstream traffic while risking a degraded second parse overwriting a
    // good first one.

    if (!isCompatibleRedditPayload(normalizedPayload, upstreamPath)) {
      return null;
    }

    const finalPayload = applyMediaSourcePreference(normalizedPayload, 'https://old.reddit.com', mediaPref);
    const normalizedBody = JSON.stringify(finalPayload);
    const quality = getPayloadQualityScore(finalPayload, upstreamPath);

    return new Response(normalizedBody, {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': SUCCESS_CACHE_CONTROL,
        'X-RedAlt-Fallback': 'old-reddit-html',
        'X-RedAlt-Instance': 'https://old.reddit.com',
        'X-RedAlt-Instance-Method': 'html',
        'X-RedAlt-Payload-Quality': String(quality),
      },
    });
  } catch {
    return null;
  }
}

function escapeXml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function escapeCdata(value: unknown): string {
  return String(value ?? '').replace(/\]\]>/g, ']]]]><![CDATA[>');
}

// feed2json.org answers 200 with `{"err":"Error processing feed"}` for a share
// of feeds depending on how Reddit throttles it at that moment, and it rejects
// several of the query strings we build for Reddit's own RSS endpoints:
// `limit` on listings and the `sort`/`type` params on `/search.rss` are the
// usual offenders. Degraded mirrors therefore run through reduced query
// variants — the widest request first, then the same path without the query at
// all, which is the form that survives most often.
function buildMirrorRssCandidates(rssPath: string, upstreamPath: string): string[] {
  const candidates: string[] = [];
  const seen = new Set<string>();
  const add = (value: string | null | undefined) => {
    if (!value || seen.has(value)) {
      return;
    }

    seen.add(value);
    candidates.push(value);
  };

  add(rssPath);

  const [basePath, rawQuery = ''] = rssPath.split('?');
  const params = new URLSearchParams(rawQuery);
  const requested = new URLSearchParams(upstreamPath.split('?')[1] ?? '');
  const isSearch =
    (upstreamPath.split('?')[0] ?? '').replace(/\.json$/i, '') === '/search';
  const isCommentThread = isCommentThreadPath(upstreamPath);

  if (!isCommentThread) {
    params.delete('limit');
    const withoutLimit = params.toString();
    add(withoutLimit ? `${basePath}?${withoutLimit}` : basePath);
  }

  if (isSearch) {
    // Reddit's RSS search endpoints are relevance-ordered, so keep only the
    // query (and time window) when the mirror refuses the full parameter set.
    // A query-free `/search.rss` returns an unrelated default feed and is
    // never usable here, so it is deliberately not a candidate.
    const reduced = new URLSearchParams();
    const query = requested.get('q') ?? requested.get('query') ?? params.get('q') ?? '';

    if (query) {
      reduced.set('q', query);
    }

    const timeWindow = requested.get('t') ?? params.get('t');

    if (timeWindow) {
      reduced.set('t', timeWindow);
    }

    if (query) {
      add(`${basePath}?${reduced.toString()}`);
    }
  }

  if (!isSearch) {
    add(basePath);
  }

  return candidates;
}

function jsonFeedToRssXml(payload: unknown): string | null {
  if (!isNonEmptyRecord(payload) || !Array.isArray(payload.items)) {
    return null;
  }

  const items = payload.items.filter((item): item is Record<string, unknown> => isNonEmptyRecord(item));

  if (items.length === 0) {
    return null;
  }

  const entries = items.map((item) => {
    const guid = getStringField(item, 'guid') || getStringField(item, 'id') || getStringField(item, 'url');
    const url = getStringField(item, 'url') || getStringField(item, 'external_url') || guid;
    const title = getStringField(item, 'title') || 'Untitled post';
    const content =
      getStringField(item, 'content_html') ||
      getStringField(item, 'content_text') ||
      getStringField(item, 'summary');
    const date = getStringField(item, 'date_published') || getStringField(item, 'date_modified');
    const authorValue = item.author;
    const author = isNonEmptyRecord(authorValue)
      ? getStringField(authorValue, 'name')
      : typeof authorValue === 'string'
        ? authorValue
        : '';

    return (
      '<entry>' +
      `<title>${escapeXml(title)}</title>` +
      `<link href="${escapeXml(url)}" />` +
      `<id>${escapeXml(guid)}</id>` +
      `<updated>${escapeXml(date)}</updated>` +
      `<author><name>${escapeXml(author)}</name></author>` +
      `<content type="html"><![CDATA[${escapeCdata(content)}]]></content>` +
      '</entry>'
    );
  });

  return `<feed>${entries.join('')}</feed>`;
}

// rss2json.com is a second, independent RSS-to-JSON mirror. It is slower to
// fail over (it does not return JSON Feed) and caps anonymous conversions at
// ten items, but it serves a good share of the feeds feed2json rejects, so it
// runs last among the mirrors.
function rss2JsonToRssXml(payload: unknown): string | null {
  if (!isNonEmptyRecord(payload) || payload.status !== 'ok' || !Array.isArray(payload.items)) {
    return null;
  }

  const items = payload.items.filter((item): item is Record<string, unknown> => isNonEmptyRecord(item));

  if (items.length === 0) {
    return null;
  }

  const entries = items.map((item) => {
    const guid = getStringField(item, 'guid') || getStringField(item, 'link');
    const url = getStringField(item, 'link') || guid;
    const title = getStringField(item, 'title') || 'Untitled post';
    const content = getStringField(item, 'content') || getStringField(item, 'description');
    const date = getStringField(item, 'pubDate');
    const author = getStringField(item, 'author');
    const enclosureValue = item.enclosure;
    const enclosureUrl = isNonEmptyRecord(enclosureValue) ? getStringField(enclosureValue, 'link') : '';
    const enclosureType = isNonEmptyRecord(enclosureValue) ? getStringField(enclosureValue, 'type') : '';

    return (
      '<entry>' +
      `<title>${escapeXml(title)}</title>` +
      `<link href="${escapeXml(url)}" />` +
      `<id>${escapeXml(guid)}</id>` +
      `<updated>${escapeXml(date)}</updated>` +
      `<author><name>${escapeXml(author)}</name></author>` +
      (enclosureUrl ? `<enclosure url="${escapeXml(enclosureUrl)}" type="${escapeXml(enclosureType)}" />` : '') +
      `<content type="html"><![CDATA[${escapeCdata(content)}]]></content>` +
      '</entry>'
    );
  });

  return `<feed>${entries.join('')}</feed>`;
}

function normalizeMirrorPayload(xml: string, upstreamPath: string): unknown | null {
  const payload = isCommentThreadPath(upstreamPath)
    ? parseRssCommentsResponse(xml, upstreamPath)
    : parseRssListing(xml, upstreamPath);

  return isUsableRedditPayload(payload, upstreamPath) ? payload : null;
}

function mirrorSuccessResponse(payload: unknown, instance: string, method: string, upstreamPath: string): Response {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': SUCCESS_CACHE_CONTROL,
      'X-RedAlt-Fallback': 'reddit-rss-json-proxy',
      'X-RedAlt-Instance': instance,
      'X-RedAlt-Instance-Method': method,
      'X-RedAlt-Payload-Quality': String(getPayloadQualityScore(payload, upstreamPath)),
    },
  });
}

// Mirrors fail transiently per feed, so one round of candidates is not always
// enough. A short second round runs only after every candidate has failed, and
// stops immediately when the mirror itself says it is rate-limiting us: these
// are free anonymous services, and hammering one that is already throttled
// both wastes the request budget and extends the throttle for every user.
type MirrorProbeOutcome = { response: Response } | { throttled: true } | null;

const MIRROR_THROTTLE_COOLDOWN_MS = 60 * 1000;
const mirrorThrottledUntil: Record<'feed2json' | 'rss2json', number> = {
  feed2json: 0,
  rss2json: 0,
};

function isMirrorThrottled(mirror: 'feed2json' | 'rss2json'): boolean {
  return mirrorThrottledUntil[mirror] > Date.now();
}

function markMirrorThrottled(mirror: 'feed2json' | 'rss2json'): void {
  mirrorThrottledUntil[mirror] = Date.now() + MIRROR_THROTTLE_COOLDOWN_MS;
}

async function readMirrorJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

function isMirrorRateLimitMessage(message: string): boolean {
  const normalized = message.toLowerCase();

  // rss2json's anonymous throttle reads "You are converting new feeds in a
  // very short period of time"; feed2json answers a bare 429. Match on the
  // stable words of the message rather than one exact sentence.
  return (
    normalized.includes('short period') ||
    normalized.includes('too quickly') ||
    normalized.includes('too often') ||
    normalized.includes('too many') ||
    normalized.includes('rate limit') ||
    normalized.includes('rate-limit') ||
    normalized.includes('throttl') ||
    normalized.includes('capacity')
  );
}

async function fetchMirrorWithRetry(
  candidates: string[],
  probe: (redditRssPath: string) => Promise<MirrorProbeOutcome>,
  signal?: AbortSignal,
): Promise<Response | null> {
  for (let round = 0; round < MIRROR_ATTEMPT_ROUNDS; round += 1) {
    for (const candidate of candidates) {
      if (signal?.aborted) {
        return null;
      }

      const outcome = await probe(candidate);

      if (outcome && 'response' in outcome) {
        return outcome.response;
      }

      if (outcome && 'throttled' in outcome) {
        return null;
      }
    }

    if (round < MIRROR_ATTEMPT_ROUNDS - 1 && !signal?.aborted) {
      await new Promise((resolve) => {
        globalThis.setTimeout(resolve, MIRROR_RETRY_DELAY_MS);
      });
    }
  }

  return null;
}

async function fetchViaRss2JsonMirror(
  upstreamPath: string,
  env: RedditProxyEnv | undefined,
  options: RedditProxyOptions,
  signal?: AbortSignal,
): Promise<Response | null> {
  const rssPath = buildRssPath(upstreamPath);
  const candidates = rssPath ? buildMirrorRssCandidates(rssPath, upstreamPath) : [];

  if (candidates.length === 0 || isMirrorThrottled('rss2json')) {
    return null;
  }

  const probe = async (redditRssPath: string): Promise<MirrorProbeOutcome> => {
    try {
      // With an operator-provided key the anonymous ten-item cap and `count`
      // restriction lift (rss2json docs: `count` requires an api key), so the
      // mirror can serve full pages and usable synthetic pagination.
      const apiKey = env?.REDDIT_RSS2JSON_API_KEY ?? '';
      const keyParams = apiKey ? `&api_key=${encodeURIComponent(apiKey)}&count=50` : '';
      const response = await fetchWithTimeout(
        `https://api.rss2json.com/v1/api.json?rss_url=${encodeURIComponent(`https://www.reddit.com${redditRssPath}`)}${keyParams}`,
        {
          headers: {
            Accept: 'application/json',
            'User-Agent': getProxyUserAgent(env, options),
          },
        },
        MIRROR_REQUEST_TIMEOUT_MS,
        signal,
      );

      if (!response.ok || !isJsonContentType(response.headers.get('content-type'))) {
        return null;
      }

      const payload = await readMirrorJson(response);
      const message = isNonEmptyRecord(payload) ? getStringField(payload, 'message') : '';

      // Anonymous conversions are throttled with `status: "error"` and a
      // "converting new feeds in a very short period" message, not a 429.
      if (isMirrorRateLimitMessage(message)) {
        markMirrorThrottled('rss2json');
        return { throttled: true };
      }

      const xml = rss2JsonToRssXml(payload);

      if (!xml) {
        return null;
      }

      const normalizedPayload = normalizeMirrorPayload(xml, upstreamPath);

      if (!normalizedPayload) {
        return null;
      }

      return {
        response: mirrorSuccessResponse(normalizedPayload, 'https://api.rss2json.com', 'rss2json', upstreamPath),
      };
    } catch {
      return null;
    }
  };

  return fetchMirrorWithRetry(candidates, probe, signal);
}

async function fetchViaJsonFeedRssProxy(
  upstreamPath: string,
  env: RedditProxyEnv | undefined,
  options: RedditProxyOptions,
  signal?: AbortSignal,
): Promise<Response | null> {
  const rssPath = buildRssPath(upstreamPath);
  const candidates = rssPath ? buildMirrorRssCandidates(rssPath, upstreamPath) : [];

  if (candidates.length === 0 || isMirrorThrottled('feed2json')) {
    return null;
  }

  const probe = async (redditRssPath: string): Promise<MirrorProbeOutcome> => {
    const redditRssUrl = `https://www.reddit.com${redditRssPath}`;
    const proxyUrl = `https://feed2json.org/convert?url=${encodeURIComponent(redditRssUrl)}`;

    try {
      const response = await fetchWithTimeout(
        proxyUrl,
        {
          headers: {
            Accept: 'application/json',
            'User-Agent': getProxyUserAgent(env, options),
          },
        },
        MIRROR_REQUEST_TIMEOUT_MS,
        signal,
      );

      // feed2json throttles with a bare 429 (sometimes before the JSON body),
      // so the status alone has to end the attempt rather than burn the rest
      // of the candidate list against a service that is refusing us.
      if (response.status === 429) {
        markMirrorThrottled('feed2json');
        return { throttled: true };
      }

      if (!response.ok || !isJsonContentType(response.headers.get('content-type'))) {
        return null;
      }

      const payload = await readMirrorJson(response);

      if (isNonEmptyRecord(payload) && typeof payload.err === 'string') {
        const error = payload.err.toLowerCase();

        if (isMirrorRateLimitMessage(error) || error.includes('rate')) {
          markMirrorThrottled('feed2json');
          return { throttled: true };
        }

        return null;
      }

      const xml = jsonFeedToRssXml(payload);

      if (!xml) {
        return null;
      }

      const normalizedPayload = normalizeMirrorPayload(xml, upstreamPath);

      if (!normalizedPayload) {
        return null;
      }

      return {
        response: mirrorSuccessResponse(normalizedPayload, 'https://feed2json.org', 'json-feed', upstreamPath),
      };
    } catch {
      return null;
    }
  };

  return fetchMirrorWithRetry(candidates, probe, signal);
}

function raceUsablePublicInstance(
  bases: string[],
  upstreamPath: string,
  env: RedditProxyEnv | undefined,
  options: RedditProxyOptions,
  mediaPref: MediaPref,
  signal?: AbortSignal,
): Promise<{ base: string; response: Response; quality: number } | null> {
  return new Promise((resolve) => {
    if (bases.length === 0) {
      resolve(null);
      return;
    }

    let remaining = bases.length;
    let settled = false;
    const controllers = bases.map(() => new AbortController());

    const finish = (value: { base: string; response: Response; quality: number } | null) => {
      if (!settled) {
        settled = true;
        signal?.removeEventListener('abort', onParentAbort);
        controllers.forEach((controller) => controller.abort());
        resolve(value);
      }
    };

    const onParentAbort = () => finish(null);

    if (signal?.aborted) {
      finish(null);
      return;
    }

    signal?.addEventListener('abort', onParentAbort, { once: true });

    bases.forEach((base, index) => {
      fetchFromPublicInstance(base, upstreamPath, env, options, mediaPref, controllers[index].signal)
        .then((response) => {
          if (response) {
            markPublicInstanceSuccess(base);
            finish({
              base,
              response,
              quality: Number(response.headers.get('X-RedAlt-Payload-Quality') ?? '0') || 0,
            });
          } else {
            markPublicInstanceFailure(base);
          }
        })
        .catch(() => {
          if (!controllers[index].signal.aborted) markPublicInstanceFailure(base);
        })
        .finally(() => {
          remaining -= 1;

          if (remaining === 0) {
            finish(null);
          }
        });
    });
  });
}

async function fetchViaPublicInstances(
  upstreamPath: string,
  env: RedditProxyEnv | undefined,
  options: RedditProxyOptions,
  mediaPref: MediaPref,
  signal?: AbortSignal,
): Promise<Response | null> {
  if (!publicInstanceFallbackEnabled(env) || !isPublicFallbackPath(upstreamPath)) {
    return null;
  }

  const urls = await getPublicInstanceUrls(env, options, signal);
  const { candidates: rankedCandidates, skipped } = getPublicInstanceCandidates(urls);
  const configuredKeys = new Set(
    (env?.REDDIT_PUBLIC_INSTANCE_BASES ?? '')
      .split(',')
      .map((base) => getPublicInstanceHealthKey(base))
      .filter(Boolean),
  );
  // An operator-provided instance is intentional configuration, not a generic
  // mirror candidate. Preserve that preference before applying the small cap.
  const candidates = [
    ...rankedCandidates.filter((base) => configuredKeys.has(getPublicInstanceHealthKey(base))),
    ...rankedCandidates.filter((base) => !configuredKeys.has(getPublicInstanceHealthKey(base))),
  ];
  const attempted: string[] = [];
  const batchSize = MAX_PUBLIC_INSTANCE_CANDIDATES;
  let bestWinner: { base: string; response: Response; quality: number } | null = null;

  for (let index = 0; index < Math.min(candidates.length, MAX_PUBLIC_INSTANCE_CANDIDATES); index += batchSize) {
    if (signal?.aborted) {
      break;
    }

    const batch = candidates.slice(index, index + batchSize);
    attempted.push(...batch);

    const winner = await raceUsablePublicInstance(batch, upstreamPath, env, options, mediaPref, signal);

    if (!winner?.response) {
      continue;
    }

    if (!isCommentThreadPath(upstreamPath) || winner.quality >= COMMENT_THREAD_GOOD_PAYLOAD_SCORE) {
      winner.response.headers.set('X-RedAlt-Instance-Attempts', formatInstanceHeader(attempted));

      if (skipped.length > 0) {
        winner.response.headers.set('X-RedAlt-Skipped-Instances', formatInstanceHeader(skipped));
      }

      return winner.response;
    }

    if (!bestWinner || winner.quality > bestWinner.quality) {
      bestWinner = winner;
    }
  }

  if (bestWinner?.response) {
    bestWinner.response.headers.set('X-RedAlt-Instance-Attempts', formatInstanceHeader(attempted));

    if (skipped.length > 0) {
      bestWinner.response.headers.set('X-RedAlt-Skipped-Instances', formatInstanceHeader(skipped));
    }

    return bestWinner.response;
  }

  return null;
}

// One bounded opportunistic read against old.reddit HTML to replace a flat
// RSS/mirror comment payload with the real nested thread. Called only after a
// degraded source has already succeeded for a comment-thread detail, so the
// only question left is "is the candidate genuinely better?" — any failure
// (timeout, non-OK status, unparseable HTML, worse quality) silently keeps the
// flat payload. This must never call markRedditOwnedBlock(): the main journey
// owned the circuit-breaker decisions and this read is quiet opportunism.
async function enrichFlatDetailFromOldRedditHtml(
  flatResponse: Response,
  upstreamPath: string,
  env: RedditProxyEnv | undefined,
  options: RedditProxyOptions,
  mediaPref: MediaPref,
  signal?: AbortSignal,
): Promise<Response | null> {
  // The flat body is read through a clone so the untouched response can still
  // reach the client when the enrichment attempt fails.
  let flatPayload: unknown = null;

  try {
    flatPayload = await flatResponse.clone().json();
  } catch {
    flatPayload = null;
  }

  const headerQuality = Number(flatResponse.headers.get('X-RedAlt-Payload-Quality') ?? '');
  const flatQuality =
    Number.isFinite(headerQuality) && headerQuality > 0
      ? headerQuality
      : flatPayload
        ? getPayloadQualityScore(flatPayload, upstreamPath)
        : 0;
  const flatCommentCount = Array.isArray(flatPayload)
    ? listingChildren((flatPayload as unknown[])[1]).length
    : 0;

  const htmlPath = buildPublicHtmlPath(upstreamPath);

  if (!htmlPath || signal?.aborted) {
    return null;
  }

  try {
    await paceRedditOwnedRequest(`https://old.reddit.com${htmlPath}`, signal);

    const htmlResponse = await fetchWithTimeout(
      `https://old.reddit.com${htmlPath}`,
      {
        headers: {
          Accept: 'text/html',
          'User-Agent': PUBLIC_INSTANCE_BROWSER_USER_AGENT,
        },
      },
      OLD_REDDIT_FLAT_DETAIL_ENRICH_TIMEOUT_MS,
      signal,
    );

    if (!htmlResponse.ok || signal?.aborted) {
      return null;
    }

    const html = await htmlResponse.text();
    const parsedPayload = parseOldRedditCommentsResponse(html, upstreamPath, 'https://old.reddit.com');

    if (!Array.isArray(parsedPayload) || !isCompatibleRedditPayload(parsedPayload, upstreamPath)) {
      return null;
    }

    const enrichedPayload = applyMediaSourcePreference(parsedPayload, 'https://old.reddit.com', mediaPref);
    const enrichedQuality = getPayloadQualityScore(enrichedPayload, upstreamPath);
    const enrichedCommentCount = listingChildren((enrichedPayload as unknown[])[1]).length;

    // Never downgrade: prefer strictly better quality; at equal quality only a
    // strictly larger comment set wins, mirroring the flat payload the user
    // would otherwise receive.
    const accept =
      enrichedQuality > flatQuality ||
      (enrichedQuality === flatQuality && enrichedCommentCount > flatCommentCount);

    if (!accept || signal?.aborted) {
      return null;
    }

    // Keep the flat response's source headers for provenance, but re-branch
    // the method so the merged old.reddit step stays auditable, and mark the
    // enrichment explicitly.
    const headers = new Headers({
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': SUCCESS_CACHE_CONTROL,
      'X-RedAlt-Fallback': flatResponse.headers.get('X-RedAlt-Fallback') ?? 'reddit-rss',
      'X-RedAlt-Instance-Method': 'rss+old-reddit-html',
      'X-RedAlt-Payload-Quality': String(enrichedQuality),
      'X-RedAlt-Enriched': 'old-reddit-html',
    });

    const instanceHeader = flatResponse.headers.get('X-RedAlt-Instance');

    if (instanceHeader) {
      headers.set('X-RedAlt-Instance', instanceHeader);
    }

    return new Response(JSON.stringify(enrichedPayload), {
      status: 200,
      headers,
    });
  } catch {
    return null;
  }
}

async function fetchViaRedditRss(
  upstreamPath: string,
  env: RedditProxyEnv | undefined,
  options: RedditProxyOptions,
  signal?: AbortSignal,
): Promise<Response | null> {
  const rssPath = buildRssPath(upstreamPath);

  if (!rssPath) {
    return null;
  }

  if (isRedditOwnedCoolingDown()) {
    return redditOwnedBlockedResponse();
  }

  try {
    await paceRedditOwnedRequest(`https://www.reddit.com${rssPath}`, signal);

    const response = await fetchWithTimeout(
      `https://www.reddit.com${rssPath}`,
      {
        headers: {
          Accept: 'application/rss+xml, application/xml, text/xml',
          'User-Agent': getProxyUserAgent(env, options),
        },
      },
      // Tight on purpose: a healthy RSS answer arrives in ~1s, and the listing
      // deadline must leave room for the mirror tier after this fails.
      3000,
      signal,
    );

    if (!response.ok) {
      if (response.status === 429) {
        markRedditOwnedBlock();
        return rateLimitedResponse(response);
      }

      if (response.status === 403 || response.status === 451) {
        markRedditOwnedBlock();
        return redditOwnedBlockedResponse();
      }

      return null;
    }

    const body = await response.text();
    const normalizedPayload = isCommentThreadPath(upstreamPath)
      ? parseRssCommentsResponse(body, upstreamPath)
      : parseRssListing(body, upstreamPath);

    if (!isCompatibleRedditPayload(normalizedPayload, upstreamPath)) {
      return null;
    }

    return new Response(JSON.stringify(normalizedPayload), {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': SUCCESS_CACHE_CONTROL,
        'X-RedAlt-Fallback': 'reddit-rss',
      },
    });
  } catch {
    return null;
  }
}
