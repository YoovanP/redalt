import { handleRedditProxyRequest, REDDIT_PROXY_USER_AGENT, type RedditProxyEnv } from '../../../api/redditProxy.ts';

type PagesFunctionContext = {
  request: Request;
  params: {
    path?: string | string[];
  };
  env?: RedditProxyEnv;
  waitUntil?: (promise: Promise<unknown>) => void;
};

// Minimal structural types for the Cloudflare Pages runtime pieces this
// function uses. They are declared locally so the file also runs under plain
// Node (tests, tooling) where the Workers type declarations are absent.
type EdgeCache = {
  match(request: Request): Promise<Response | undefined>;
  put(request: Request, response: Response): Promise<void>;
  delete(request: Request): Promise<boolean>;
};

// Mirrors the OfficialTokenCacheAdapter contract shared with
// api/redditProxy.ts (structurally identical, so the shared core can consume
// it whether or not it has landed in the shared module yet).
type CachedOfficialTokenEntry = {
  value: string;
  expiresAt: number;
};

type OfficialTokenCacheAdapter = {
  get(cacheKey: string): Promise<CachedOfficialTokenEntry | null> | CachedOfficialTokenEntry | null;
  set(cacheKey: string, entry: CachedOfficialTokenEntry, ttlSeconds: number): Promise<void> | void;
  delete?(cacheKey: string): Promise<void> | void;
};

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Accept',
};

type CorsPolicy = {
  allowAll: boolean;
  allowedOrigins: string[];
};

// Optional comma-separated origin allowlist, mirroring fly-proxy semantics:
// unset or empty means "*" (backwards compatible); otherwise only matching
// Origins are reflected and Vary: Origin is added.
function resolveCorsPolicy(env: RedditProxyEnv | undefined): CorsPolicy {
  const allowedOrigins = (env?.CORS_ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  return { allowAll: allowedOrigins.length === 0, allowedOrigins };
}

// Append to Vary instead of overwriting so tokens an upstream or stored
// response already carried survive; deduplicated case-insensitively.
function mergeVary(headers: Headers, value: string): void {
  const existing = headers.get('Vary');
  const tokens = existing
    ? existing.split(',').map((token) => token.trim()).filter(Boolean)
    : [];
  const seen = new Set(tokens.map((token) => token.toLowerCase()));

  for (const token of value.split(',')) {
    const trimmed = token.trim();

    if (trimmed && !seen.has(trimmed.toLowerCase())) {
      tokens.push(trimmed);
      seen.add(trimmed.toLowerCase());
    }
  }

  if (tokens.length > 0) {
    headers.set('Vary', tokens.join(', '));
  }
}

// Applied only when a storeable response arrives without its own s-maxage;
// otherwise the upstream/gateway Cache-Control is preserved verbatim so
// stale-while-revalidate / stale-if-error windows survive at the edge.
const DEFAULT_PUBLIC_CACHE_CONTROL =
  'public, max-age=30, s-maxage=120, stale-while-revalidate=300, stale-if-error=3600';

// Synthetic origin for OAuth token entries in caches.default. The cache key
// itself is SHA-256-hashed first, so no raw client id / device id ever appears
// in a URL.
const TOKEN_CACHE_URL_BASE = 'https://redalt-internal.cache/oauth-token';

// Cache-confusion defense: entries are only accepted when they carry the
// marker header this adapter writes, and even then the payload is bounded to
// what a Reddit OAuth token can plausibly look like.
const TOKEN_CACHE_MARKER_HEADER = 'X-RedAlt-Internal';
const TOKEN_CACHE_MARKER_VALUE = 'oauth-token';
const MAX_TOKEN_VALUE_LENGTH = 4096;
const MAX_TOKEN_EXPIRES_AT_FUTURE_MS = (86_400 + 300) * 1000;

// Skip edge-caching responses that declare a body over this cap; responses
// without a Content-Length stay cacheable because Cloudflare streams them.
const MAX_STOREABLE_EDGE_BYTES = 10 * 1024 * 1024;

function withCors(headers: HeadersInit, origin: string | undefined, policy: CorsPolicy): Headers {
  const merged = new Headers(headers);

  if (policy.allowAll) {
    merged.set('Access-Control-Allow-Origin', '*');
  } else {
    // Edge-cached responses carry CORS headers baked in. Drop any stale
    // reflected origin before applying this request's policy so a cached
    // entry can never leak another origin's Allow-Origin value, then merge
    // Vary: Origin into whatever the stored response already declared.
    merged.delete('Access-Control-Allow-Origin');

    if (origin && policy.allowedOrigins.includes(origin)) {
      merged.set('Access-Control-Allow-Origin', origin);
    }

    mergeVary(merged, 'Origin');
  }

  for (const [key, value] of Object.entries(CORS_HEADERS)) {
    merged.set(key, value);
  }

  return merged;
}

function buildUpstreamPath(paramsPath: string | string[] | undefined, url: URL): string {
  const path = Array.isArray(paramsPath) ? paramsPath.join('/') : paramsPath ?? '';
  const normalizedPath = path.replace(/^\/+/, '');

  return `/${normalizedPath}${url.search}`;
}

function getEdgeCache(): EdgeCache | null {
  try {
    const caches = (globalThis as { caches?: { default?: EdgeCache } }).caches;
    const cache = caches?.default;

    if (cache && typeof cache.match === 'function' && typeof cache.put === 'function') {
      return cache;
    }

    return null;
  } catch {
    return null;
  }
}

// Run a background cache write through waitUntil when the runtime provides it,
// otherwise fire-and-forget. Errors are always swallowed: a cache write must
// never fail the request or surface an unhandled rejection.
function scheduleCacheWrite(
  waitUntil: ((promise: Promise<unknown>) => void) | undefined,
  promise: Promise<unknown>,
): Promise<void> {
  const guarded = promise.then(
    () => undefined,
    () => undefined,
  );

  if (waitUntil) {
    waitUntil(guarded);
  } else {
    void guarded;
  }

  return guarded;
}

type SubtleDigest = {
  digest(algorithm: string, data: Uint8Array): Promise<ArrayBuffer>;
};

async function sha256Hex(input: string): Promise<string> {
  const subtle = (globalThis as { crypto?: { subtle?: SubtleDigest } }).crypto?.subtle;

  if (!subtle) {
    throw new Error('WebCrypto subtle digest is unavailable');
  }

  const digest = await subtle.digest('SHA-256', new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function buildTokenCache(
  edgeCache: EdgeCache,
  waitUntil?: (promise: Promise<unknown>) => void,
): OfficialTokenCacheAdapter {
  const toRequest = async (cacheKey: string): Promise<Request> =>
    new Request(`${TOKEN_CACHE_URL_BASE}/${await sha256Hex(cacheKey)}`);

  return {
    async get(cacheKey) {
      try {
        const cached = await edgeCache.match(await toRequest(cacheKey));

        if (!cached || !cached.ok) {
          return null;
        }

        // Only trust entries this adapter wrote: a foreign response parked
        // under the synthetic URL must never be adopted as an OAuth token.
        if (cached.headers.get(TOKEN_CACHE_MARKER_HEADER) !== TOKEN_CACHE_MARKER_VALUE) {
          return null;
        }

        const payload = (await cached.json()) as Partial<CachedOfficialTokenEntry> | null;

        if (!payload || typeof payload.value !== 'string' || typeof payload.expiresAt !== 'number') {
          return null;
        }

        const now = Date.now();

        if (
          payload.value.length > MAX_TOKEN_VALUE_LENGTH ||
          !Number.isFinite(payload.expiresAt) ||
          payload.expiresAt <= now ||
          payload.expiresAt - now > MAX_TOKEN_EXPIRES_AT_FUTURE_MS
        ) {
          return null;
        }

        return { value: payload.value, expiresAt: payload.expiresAt };
      } catch {
        return null;
      }
    },
    set(cacheKey, entry, ttlSeconds) {
      try {
        return scheduleCacheWrite(
          waitUntil,
          (async () => {
            const response = new Response(JSON.stringify({ value: entry.value, expiresAt: entry.expiresAt }), {
              status: 200,
              headers: {
                'Content-Type': 'application/json; charset=utf-8',
                'Cache-Control': `public, max-age=${Math.max(30, Math.floor(ttlSeconds))}`,
                [TOKEN_CACHE_MARKER_HEADER]: TOKEN_CACHE_MARKER_VALUE,
              },
            });

            await edgeCache.put(await toRequest(cacheKey), response);
          })(),
        );
      } catch {
        // A token cache write must never break the OAuth flow.
      }
    },
    delete(cacheKey) {
      try {
        return scheduleCacheWrite(
          waitUntil,
          (async () => {
            await edgeCache.delete(await toRequest(cacheKey));
          })(),
        );
      } catch {
        // A token cache delete must never break the OAuth flow.
      }
    },
  };
}

export function isStoreableEdgeResponse(response: Response): boolean {
  const contentType = (response.headers.get('Content-Type') ?? '').toLowerCase();
  const cacheControl = response.headers.get('Cache-Control') ?? '';
  const contentLength = response.headers.get('Content-Length');

  if (contentLength !== null) {
    const declaredBytes = Number(contentLength);

    // A declared body over the cap would bloat the shared PoP cache; an
    // unparseable value is refused the same way. Responses without a
    // Content-Length stay cacheable because Cloudflare streams them.
    if (!Number.isFinite(declaredBytes) || declaredBytes > MAX_STOREABLE_EDGE_BYTES) {
      return false;
    }
  }

  return (
    response.ok &&
    (contentType.includes('application/json') || contentType.includes('+json')) &&
    response.headers.get('X-RedAlt-Cache') !== 'stale' &&
    !/\b(?:private|no-store)\b/i.test(cacheControl)
  );
}

export async function onRequest(context: PagesFunctionContext): Promise<Response> {
  const corsPolicy = resolveCorsPolicy(context.env);
  const requestOrigin = context.request.headers.get('Origin') ?? undefined;

  if (context.request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: withCors({}, requestOrigin, corsPolicy),
    });
  }

  if (context.request.method !== 'GET') {
    return new Response('Method not allowed', {
      status: 405,
      headers: withCors(
        {
          Allow: 'GET, OPTIONS',
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'no-store',
        },
        requestOrigin,
        corsPolicy,
      ),
    });
  }

  const incomingUrl = new URL(context.request.url);
  const upstreamPath = buildUpstreamPath(context.params.path, incomingUrl);
  const edgeCache = getEdgeCache();
  const cacheKey = new Request(incomingUrl.toString(), { method: 'GET' });

  if (edgeCache) {
    let cached: Response | undefined;

    try {
      cached = await edgeCache.match(cacheKey);
    } catch {
      cached = undefined;
    }

    if (cached) {
      const headers = withCors(cached.headers, requestOrigin, corsPolicy);
      headers.set('X-RedAlt-Cache', 'edge-hit');

      return new Response(cached.body, {
        status: cached.status,
        statusText: cached.statusText,
        headers,
      });
    }
  }

  const tokenCache = edgeCache ? buildTokenCache(edgeCache, context.waitUntil) : undefined;
  const proxyOptions: Parameters<typeof handleRedditProxyRequest>[2] & {
    tokenCache?: OfficialTokenCacheAdapter;
  } = {
    userAgentFallback: REDDIT_PROXY_USER_AGENT,
    tokenCache,
  };

  try {
    const response = await handleRedditProxyRequest(upstreamPath, context.env, proxyOptions);
    const headers = withCors(response.headers, requestOrigin, corsPolicy);

    if (edgeCache && isStoreableEdgeResponse(response)) {
      try {
        const storeHeaders = withCors(response.headers, requestOrigin, corsPolicy);
        storeHeaders.delete('Set-Cookie');

        if (!/s-maxage=/i.test(storeHeaders.get('Cache-Control') ?? '')) {
          storeHeaders.set('Cache-Control', DEFAULT_PUBLIC_CACHE_CONTROL);
        }

        const stored = new Response(response.clone().body, {
          status: response.status,
          statusText: response.statusText,
          headers: storeHeaders,
        });

        scheduleCacheWrite(context.waitUntil, edgeCache.put(cacheKey, stored));
      } catch {
        // Edge cache writes are best effort: a throwing cache must never
        // fail the response itself.
      }
    }

    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  } catch {
    return new Response(
      JSON.stringify({
        error: 'proxy_failure',
        message: 'The Reddit gateway failed before a response was available. Please try again.',
        retryable: true,
      }),
      {
        status: 502,
        headers: withCors(
          {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
          },
          requestOrigin,
          corsPolicy,
        ),
      },
    );
  }
}
