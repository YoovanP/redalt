import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import {
  buildTokenCache,
  isStoreableEdgeResponse,
  onRequest,
} from '../functions/api/reddit/[[path]].ts';

// Fallbacks disabled so the mocked fetch only ever sees the direct
// www.reddit.com JSON path (no OAuth) or the official OAuth API path.
const BASE_ENV = {
  ENABLE_LEGACY_SCRAPE_FALLBACK: 'false',
  ENABLE_PUBLIC_INSTANCE_FALLBACK: 'false',
  ENABLE_PUBLIC_INSTANCE_DISCOVERY: 'false',
  ENABLE_MIRROR_FALLBACK: 'false',
};

const PAGE_ORIGIN = 'https://redalt.pages.dev';

function listingPayload(id) {
  return {
    kind: 'Listing',
    data: {
      after: null,
      before: null,
      children: [
        {
          kind: 't3',
          data: {
            id,
            name: `t3_${id}`,
            title: `Fixture ${id}`,
            selftext: `Fixture body ${id}`,
            permalink: `/r/test/comments/${id}/fixture/`,
          },
        },
      ],
    },
  };
}

function createMockCache(overrides = {}) {
  const store = new Map();
  const keyOf = (request) => `${request.method} ${request.url}`;

  return {
    store,
    keyOf,
    async match(request) {
      const hit = store.get(keyOf(request));
      return hit ? hit.clone() : undefined;
    },
    async put(request, response) {
      store.set(keyOf(request), response);
    },
    async delete(request) {
      return store.delete(keyOf(request));
    },
    ...overrides,
  };
}

async function withMocks({ cache, fetchImpl }, run) {
  const originalCaches = globalThis.caches;
  const originalFetch = globalThis.fetch;

  if (cache) {
    globalThis.caches = { default: cache };
  }

  globalThis.fetch = fetchImpl;

  try {
    return await run();
  } finally {
    globalThis.fetch = originalFetch;

    if (cache) {
      if (originalCaches === undefined) {
        delete globalThis.caches;
      } else {
        globalThis.caches = originalCaches;
      }
    }
  }
}

function makeContext({ url, method = 'GET', path, env, waited, headers }) {
  return {
    request: new Request(url, { method, headers }),
    params: { path },
    env,
    waitUntil: (promise) => {
      waited.push(promise);
    },
  };
}

function pageUrl(upstreamPath) {
  return `${PAGE_ORIGIN}/api/reddit${upstreamPath}`;
}

function pageCacheKey(upstreamPath) {
  return `GET ${pageUrl(upstreamPath)}`;
}

function upstreamPathToParams(upstreamPath) {
  const [path, query = ''] = upstreamPath.split('?');
  return {
    path: path.split('/').filter(Boolean),
    url: pageUrl(upstreamPath),
    query,
  };
}

// Mirrors the synthetic URL scheme of the token-cache adapter: the cache key
// is SHA-256-hashed before it ever appears in a URL.
function tokenCacheUrl(cacheKey) {
  const hash = createHash('sha256').update(cacheKey).digest('hex');
  return `https://redalt-internal.cache/oauth-token/${hash}`;
}

function anonEnv(clientId, deviceId) {
  return {
    ...BASE_ENV,
    REDDIT_ANON_CLIENT_ID: clientId,
    REDDIT_ANON_DEVICE_ID: deviceId,
  };
}

function varyIncludesOrigin(headers) {
  return /(^|,)\s*Origin\s*(,|$)/i.test(headers.get('Vary') ?? '');
}

test('OPTIONS returns 204 with CORS headers and POST returns 405', async () => {
  const optionsResponse = await onRequest(
    makeContext({
      url: pageUrl('/r/test/hot.json'),
      method: 'OPTIONS',
      path: ['r', 'test', 'hot.json'],
      env: BASE_ENV,
      waited: [],
    }),
  );

  assert.equal(optionsResponse.status, 204);
  assert.equal(optionsResponse.headers.get('Access-Control-Allow-Origin'), '*');
  assert.equal(optionsResponse.headers.get('Access-Control-Allow-Methods'), 'GET, OPTIONS');
  assert.equal(optionsResponse.headers.get('Access-Control-Allow-Headers'), 'Content-Type, Accept');

  const postResponse = await onRequest(
    makeContext({
      url: pageUrl('/r/test/hot.json'),
      method: 'POST',
      path: ['r', 'test', 'hot.json'],
      env: BASE_ENV,
      waited: [],
    }),
  );

  assert.equal(postResponse.status, 405);
  assert.equal(postResponse.headers.get('Allow'), 'GET, OPTIONS');
  assert.equal(postResponse.headers.get('Access-Control-Allow-Origin'), '*');
});

test('GET edge-caches a public JSON response and serves the repeat request from caches.default', async () => {
  const upstreamPath = '/r/edgecache/hot.json?limit=2';
  const directUrl = `https://www.reddit.com${upstreamPath}`;
  const cache = createMockCache();
  const fetchCalls = [];

  await withMocks(
    {
      cache,
      fetchImpl: async (input) => {
        const url = String(input);
        fetchCalls.push(url);

        if (url === directUrl) {
          return Response.json(listingPayload('edge1'));
        }

        return new Response('unexpected upstream call', { status: 503 });
      },
    },
    async () => {
      const firstWaited = [];
      const first = await onRequest(
        makeContext({
          url: pageUrl(upstreamPath),
          path: upstreamPathToParams(upstreamPath).path,
          env: BASE_ENV,
          waited: firstWaited,
        }),
      );

      assert.equal(first.status, 200);
      assert.equal(first.headers.get('Access-Control-Allow-Origin'), '*');
      assert.notEqual(first.headers.get('X-RedAlt-Cache'), 'edge-hit');
      assert.match(first.headers.get('Cache-Control') ?? '', /s-maxage=120/);
      const firstBody = await first.text();

      await Promise.all(firstWaited);

      assert.equal(fetchCalls.length, 1);
      assert.equal(cache.store.size, 1);

      const stored = cache.store.get(pageCacheKey(upstreamPath));
      assert.ok(stored, 'expected the response to be stored under the incoming GET URL');
      assert.equal(stored.status, 200);
      assert.match(stored.headers.get('Cache-Control') ?? '', /s-maxage=120/);
      assert.match(stored.headers.get('Cache-Control') ?? '', /stale-while-revalidate=300/);
      assert.match(stored.headers.get('Cache-Control') ?? '', /stale-if-error=3600/);
      assert.equal(stored.headers.get('Set-Cookie'), null);
      assert.equal(stored.headers.get('Access-Control-Allow-Origin'), '*');
      assert.equal(await stored.clone().text(), firstBody);

      const secondWaited = [];
      const second = await onRequest(
        makeContext({
          url: pageUrl(upstreamPath),
          path: upstreamPathToParams(upstreamPath).path,
          env: BASE_ENV,
          waited: secondWaited,
        }),
      );

      assert.equal(second.status, 200);
      assert.equal(second.headers.get('X-RedAlt-Cache'), 'edge-hit');
      assert.equal(second.headers.get('Access-Control-Allow-Origin'), '*');
      assert.equal(await second.text(), firstBody);
      await Promise.all(secondWaited);

      assert.equal(fetchCalls.length, 1, 'edge hit must not trigger another upstream fetch');
      assert.equal(cache.store.size, 1);
    },
  );
});

test('GET responses with a private Cache-Control (app-only OAuth) are not stored in the edge cache', async () => {
  const upstreamPath = '/r/privfeed/hot.json?limit=2';
  const tokenUrl = 'https://www.reddit.com/api/v1/access_token';
  const apiUrl = `https://oauth.reddit.com${upstreamPath}`;
  const cache = createMockCache();
  const fetchCalls = [];
  const env = {
    ...BASE_ENV,
    REDDIT_CLIENT_ID: 'edge-private-client',
    REDDIT_CLIENT_SECRET: 'edge-private-secret',
  };

  await withMocks(
    {
      cache,
      fetchImpl: async (input) => {
        const url = String(input);
        fetchCalls.push(url);

        if (url === tokenUrl) {
          return Response.json({ access_token: 'edge-private-token', expires_in: 3600, token_type: 'bearer' });
        }

        if (url === apiUrl) {
          return Response.json(listingPayload('priv1'));
        }

        return new Response('unexpected upstream call', { status: 503 });
      },
    },
    async () => {
      const waited = [];
      const response = await onRequest(
        makeContext({
          url: pageUrl(upstreamPath),
          path: upstreamPathToParams(upstreamPath).path,
          env,
          waited,
        }),
      );

      assert.equal(response.status, 200);
      assert.match(response.headers.get('Cache-Control') ?? '', /\bprivate\b/);
      await response.text();
      await Promise.all(waited);

      assert.equal(
        cache.store.has(pageCacheKey(upstreamPath)),
        false,
        'private responses must never be pinned in the edge cache',
      );
    },
  );
});

test('anon-client responses use the public Cache-Control and are stored at the edge, with the token cached under a hashed URL', async () => {
  // Depends on the shared api/redditProxy.ts contract: anon-client mode emits
  // the public SUCCESS_CACHE_CONTROL and persists OAuth tokens through the
  // tokenCache adapter.
  const upstreamPath = '/r/anonfeed/hot.json?limit=2';
  const tokenUrl = 'https://www.reddit.com/api/v1/access_token';
  const apiUrl = `https://oauth.reddit.com${upstreamPath}`;
  const anonClientId = 'edge-anon-client-123';
  const anonDeviceId = '3f6b2a1c-9d4e-4f5a-8b7c-1d2e3f4a5b6c';
  const cache = createMockCache();
  const fetchCalls = [];
  const env = {
    ...BASE_ENV,
    REDDIT_ANON_CLIENT_ID: anonClientId,
    REDDIT_ANON_DEVICE_ID: anonDeviceId,
  };

  await withMocks(
    {
      cache,
      fetchImpl: async (input) => {
        const url = String(input);
        fetchCalls.push(url);

        if (url === tokenUrl) {
          return Response.json({ access_token: 'edge-anon-token', expires_in: 3600, token_type: 'bearer' });
        }

        if (url === apiUrl) {
          return Response.json(listingPayload('anon1'));
        }

        return new Response('unexpected upstream call', { status: 503 });
      },
    },
    async () => {
      const waited = [];
      const response = await onRequest(
        makeContext({
          url: pageUrl(upstreamPath),
          path: upstreamPathToParams(upstreamPath).path,
          env,
          waited,
        }),
      );

      assert.equal(response.status, 200);
      const cacheControl = response.headers.get('Cache-Control') ?? '';
      assert.doesNotMatch(cacheControl, /\bprivate\b/);
      assert.match(cacheControl, /s-maxage=120/);
      await response.text();
      await Promise.all(waited);

      const storedPage = cache.store.get(pageCacheKey(upstreamPath));
      assert.ok(storedPage, 'anon-client public JSON should be stored in the edge cache');
      assert.match(storedPage.headers.get('Cache-Control') ?? '', /stale-if-error=3600/);

      const tokenKeys = [...cache.store.keys()].filter((key) => key.startsWith('GET https://redalt-internal.cache/oauth-token/'));
      assert.equal(tokenKeys.length, 1, 'the OAuth token should be cached under one synthetic URL');
      const tokenUrlUsed = tokenKeys[0].slice('GET '.length);
      assert.match(tokenUrlUsed, /^https:\/\/redalt-internal\.cache\/oauth-token\/[0-9a-f]{64}$/);
      assert.ok(!tokenUrlUsed.includes(anonClientId), 'raw client id must not appear in the cache URL');
      assert.ok(!tokenUrlUsed.includes(anonDeviceId), 'raw device id must not appear in the cache URL');

      const tokenEntry = cache.store.get(tokenKeys[0]);
      assert.match(tokenEntry.headers.get('Cache-Control') ?? '', /^public, max-age=\d+$/);
      const tokenPayload = await tokenEntry.clone().json();
      assert.equal(tokenPayload.value, 'edge-anon-token');
      assert.equal(typeof tokenPayload.expiresAt, 'number');
      assert.ok(tokenPayload.expiresAt > Date.now());

      const secondWaited = [];
      const second = await onRequest(
        makeContext({
          url: pageUrl(upstreamPath),
          path: upstreamPathToParams(upstreamPath).path,
          env,
          waited: secondWaited,
        }),
      );

      assert.equal(second.headers.get('X-RedAlt-Cache'), 'edge-hit');
      await second.text();
      assert.equal(fetchCalls.length, 2, 'edge hit must reuse the cached response (token + one API call)');
    },
  );
});

test('non-OK responses (invalid path 400) are not stored, and work without any edge cache', async () => {
  // No caches mock: getEdgeCache() must return null and the request must still
  // be delegated and answered.
  let fetchCount = 0;

  await withMocks(
    {
      fetchImpl: async () => {
        fetchCount += 1;
        return new Response('unexpected upstream call', { status: 503 });
      },
    },
    async () => {
      const waited = [];
      const response = await onRequest(
        makeContext({
          url: pageUrl('/evil'),
          path: 'evil',
          env: BASE_ENV,
          waited,
        }),
      );

      assert.equal(response.status, 400);
      assert.equal(response.headers.get('Access-Control-Allow-Origin'), '*');
      assert.equal(await response.text(), 'Invalid Reddit path');
      await Promise.all(waited);
      assert.equal(fetchCount, 0, 'an invalid path is rejected before any upstream call');
    },
  );
});

test('edge cache match/put failures degrade gracefully and never fail the request', async () => {
  const upstreamPath = '/r/resilient/hot.json?limit=2';
  const secondUpstreamPath = '/r/resilient/hot.json?limit=3';
  const directUrl = `https://www.reddit.com${upstreamPath}`;
  const secondDirectUrl = `https://www.reddit.com${secondUpstreamPath}`;
  const cache = createMockCache({
    match: async () => {
      throw new Error('match exploded');
    },
    put: async () => {
      throw new Error('put exploded');
    },
  });
  const fetchCalls = [];

  await withMocks(
    {
      cache,
      fetchImpl: async (input) => {
        const url = String(input);
        fetchCalls.push(url);

        if (url === directUrl) {
          return Response.json(listingPayload('res1'));
        }

        if (url === secondDirectUrl) {
          return Response.json(listingPayload('res2'));
        }

        return new Response('unexpected upstream call', { status: 503 });
      },
    },
    async () => {
      const firstWaited = [];
      const first = await onRequest(
        makeContext({
          url: pageUrl(upstreamPath),
          path: upstreamPathToParams(upstreamPath).path,
          env: BASE_ENV,
          waited: firstWaited,
        }),
      );

      assert.equal(first.status, 200);
      const firstPayload = await first.json();
      assert.equal(firstPayload.data.children[0].data.id, 'res1');
      await Promise.all(firstWaited);

      assert.equal(cache.store.size, 0, 'a throwing put must not store anything');

      // A different path avoids the shared core's in-memory response cache, so
      // a throwing edge match really does fall through to the upstream again.
      const secondWaited = [];
      const second = await onRequest(
        makeContext({
          url: pageUrl(secondUpstreamPath),
          path: upstreamPathToParams(secondUpstreamPath).path,
          env: BASE_ENV,
          waited: secondWaited,
        }),
      );

      assert.equal(second.status, 200);
      assert.equal(second.headers.get('X-RedAlt-Cache') === 'edge-hit', false);
      const secondPayload = await second.json();
      assert.equal(secondPayload.data.children[0].data.id, 'res2');
      await Promise.all(secondWaited);
      assert.equal(fetchCalls.length, 2, 'a throwing match falls through to the upstream every time');
    },
  );
});

test('a forged token-cache entry without the internal marker header is rejected and replaced via a live exchange', async () => {
  const upstreamPath = '/r/forgedtoken/hot.json?limit=2';
  const tokenUrl = 'https://www.reddit.com/api/v1/access_token';
  const apiUrl = `https://oauth.reddit.com${upstreamPath}`;
  const clientId = 'forged-entry-client';
  const deviceId = 'aaaaaaaa-1111-2222-3333-bbbbbbbbbbbb';
  const env = anonEnv(clientId, deviceId);
  const cache = createMockCache();
  const fetchCalls = [];
  const forgedKey = `GET ${tokenCacheUrl(`${clientId}:anon:${deviceId}`)}`;

  // Plausible shape under the correct synthetic URL, but no X-RedAlt-Internal
  // marker: exactly what a cache-confusion attacker could plant.
  cache.store.set(
    forgedKey,
    new Response(JSON.stringify({ value: 'forged-token', expiresAt: Date.now() + 3_600_000 }), {
      status: 200,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    }),
  );

  await withMocks(
    {
      cache,
      fetchImpl: async (input) => {
        const url = String(input);
        fetchCalls.push(url);

        if (url === tokenUrl) {
          return Response.json({ access_token: 'fresh-token', expires_in: 3600, token_type: 'bearer' });
        }

        if (url === apiUrl) {
          return Response.json(listingPayload('forged1'));
        }

        return new Response('unexpected upstream call', { status: 503 });
      },
    },
    async () => {
      const waited = [];
      const response = await onRequest(
        makeContext({
          url: pageUrl(upstreamPath),
          path: upstreamPathToParams(upstreamPath).path,
          env,
          waited,
        }),
      );

      assert.equal(response.status, 200);
      await response.text();
      await Promise.all(waited);

      assert.ok(
        fetchCalls.includes(tokenUrl),
        'a markerless cached entry must be ignored, forcing a live token exchange',
      );

      const rewritten = cache.store.get(forgedKey);
      assert.ok(rewritten, 'the live exchange should rewrite the entry under the same synthetic URL');
      assert.equal(rewritten.headers.get('X-RedAlt-Internal'), 'oauth-token');
      assert.equal((await rewritten.clone().json()).value, 'fresh-token');
    },
  );
});

test('buildTokenCache.get only accepts marked, bounded entries and set() stamps the marker', async () => {
  const cache = createMockCache();
  const waited = [];

  await withMocks(
    {
      cache,
      fetchImpl: async () => new Response('unexpected upstream call', { status: 503 }),
    },
    async () => {
      const adapter = buildTokenCache(cache, (promise) => waited.push(promise));
      const cacheKey = 'unit-client:anon:unit-device';
      const key = `GET ${tokenCacheUrl(cacheKey)}`;
      const marker = { 'X-RedAlt-Internal': 'oauth-token' };

      const seed = (entry, headers = {}) =>
        cache.store.set(
          key,
          new Response(JSON.stringify(entry), {
            status: 200,
            headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers },
          }),
        );

      // No marker header -> rejected even with a plausible shape.
      seed({ value: 'token', expiresAt: Date.now() + 60_000 });
      assert.equal(await adapter.get(cacheKey), null);

      // Marker present but oversized value -> rejected.
      seed({ value: 'x'.repeat(5000), expiresAt: Date.now() + 60_000 }, marker);
      assert.equal(await adapter.get(cacheKey), null);

      // Marker present but expiry further than 24h + 5min out -> rejected.
      seed({ value: 'token', expiresAt: Date.now() + 25 * 3_600_000 }, marker);
      assert.equal(await adapter.get(cacheKey), null);

      // Marker present, sane value and expiry -> accepted.
      const expiresAt = Date.now() + 3_600_000;
      seed({ value: 'real-token', expiresAt }, marker);
      assert.deepEqual(await adapter.get(cacheKey), { value: 'real-token', expiresAt });

      // set() stamps the marker header and the entry round-trips through get().
      cache.store.delete(key);
      await adapter.set(cacheKey, { value: 'written-token', expiresAt }, 3600);
      await Promise.all(waited);

      const written = cache.store.get(key);
      assert.ok(written, 'set() should store under the hashed synthetic URL');
      assert.equal(written.headers.get('X-RedAlt-Internal'), 'oauth-token');
      assert.deepEqual(await adapter.get(cacheKey), { value: 'written-token', expiresAt });
    },
  );
});

test('isStoreableEdgeResponse refuses bodies declared over the 10 MB cap', () => {
  const cap = 10 * 1024 * 1024;
  const jsonResponse = (headers) =>
    new Response(JSON.stringify(listingPayload('size1')), {
      status: 200,
      headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers },
    });

  // Over the cap -> not storeable.
  assert.equal(isStoreableEdgeResponse(jsonResponse({ 'Content-Length': String(cap + 1) })), false);
  assert.equal(isStoreableEdgeResponse(jsonResponse({ 'Content-Length': String(11 * 1024 * 1024) })), false);

  // At or under the cap -> still storeable.
  assert.equal(isStoreableEdgeResponse(jsonResponse({ 'Content-Length': String(cap) })), true);
  assert.equal(isStoreableEdgeResponse(jsonResponse({ 'Content-Length': '1024' })), true);

  // No Content-Length -> cacheable (Cloudflare streams the body).
  assert.equal(isStoreableEdgeResponse(jsonResponse({})), true);

  // Unparseable Content-Length -> refused.
  assert.equal(isStoreableEdgeResponse(jsonResponse({ 'Content-Length': 'lots' })), false);

  // Non-JSON and private responses remain unstoreable regardless of size.
  assert.equal(
    isStoreableEdgeResponse(
      new Response('body', { status: 200, headers: { 'Content-Type': 'text/html' } }),
    ),
    false,
  );
  assert.equal(isStoreableEdgeResponse(jsonResponse({ 'Cache-Control': 'private, max-age=60' })), false);
});

test('CORS_ALLOWED_ORIGINS reflects matching origins with Vary: Origin and never leaks a stored reflection on edge hits', async () => {
  const upstreamPath = '/r/corslist/hot.json?limit=2';
  const otherPath = '/r/corslist/new.json?limit=2';
  const directUrl = `https://www.reddit.com${upstreamPath}`;
  const otherDirectUrl = `https://www.reddit.com${otherPath}`;
  const cache = createMockCache();
  const fetchCalls = [];
  const env = {
    ...BASE_ENV,
    CORS_ALLOWED_ORIGINS: 'https://app.example.com, https://redalt.pages.dev',
  };

  await withMocks(
    {
      cache,
      fetchImpl: async (input) => {
        const url = String(input);
        fetchCalls.push(url);

        if (url === directUrl) {
          return Response.json(listingPayload('cors1'));
        }

        if (url === otherDirectUrl) {
          return Response.json(listingPayload('cors2'));
        }

        return new Response('unexpected upstream call', { status: 503 });
      },
    },
    async () => {
      const request = (path, origin, waited) =>
        onRequest(
          makeContext({
            url: pageUrl(path),
            path: upstreamPathToParams(path).path,
            env,
            waited,
            headers: origin ? { Origin: origin } : {},
          }),
        );

      // Matching origin on a fresh fetch: reflected + Vary: Origin.
      const firstWaited = [];
      const first = await request(upstreamPath, 'https://app.example.com', firstWaited);
      assert.equal(first.status, 200);
      assert.equal(first.headers.get('Access-Control-Allow-Origin'), 'https://app.example.com');
      assert.ok(varyIncludesOrigin(first.headers), 'allowlist mode must add Vary: Origin');
      const firstBody = await first.text();
      await Promise.all(firstWaited);

      // The stored entry carries the reflection and a Vary that includes Origin.
      const stored = cache.store.get(pageCacheKey(upstreamPath));
      assert.ok(stored, 'expected the response to be stored');
      assert.equal(stored.headers.get('Access-Control-Allow-Origin'), 'https://app.example.com');
      assert.ok(varyIncludesOrigin(stored.headers), 'a stored Vary must include Origin in allowlist mode');

      // Edge hit from a NON-matching origin: the stored reflection must not leak.
      const secondWaited = [];
      const second = await request(upstreamPath, 'https://evil.example', secondWaited);
      assert.equal(second.headers.get('X-RedAlt-Cache'), 'edge-hit');
      assert.equal(second.headers.get('Access-Control-Allow-Origin'), null);
      assert.ok(varyIncludesOrigin(second.headers));
      assert.equal(await second.text(), firstBody);
      await Promise.all(secondWaited);

      // Edge hit from the other allowed origin: its own reflection, not the stale one.
      const thirdWaited = [];
      const third = await request(upstreamPath, 'https://redalt.pages.dev', thirdWaited);
      assert.equal(third.headers.get('X-RedAlt-Cache'), 'edge-hit');
      assert.equal(third.headers.get('Access-Control-Allow-Origin'), 'https://redalt.pages.dev');
      await third.text();
      await Promise.all(thirdWaited);

      assert.equal(fetchCalls.length, 1, 'edge hits must not re-fetch upstream');

      // Non-matching origin on a fresh fetch: no Allow-Origin at all.
      const fourthWaited = [];
      const fourth = await request(otherPath, 'https://evil.example', fourthWaited);
      assert.equal(fourth.status, 200);
      assert.equal(fourth.headers.get('Access-Control-Allow-Origin'), null);
      await fourth.text();
      await Promise.all(fourthWaited);
      assert.equal(fetchCalls.length, 2);

      // OPTIONS preflight follows the same policy.
      const preflight = await onRequest(
        makeContext({
          url: pageUrl(upstreamPath),
          method: 'OPTIONS',
          path: upstreamPathToParams(upstreamPath).path,
          env,
          waited: [],
          headers: { Origin: 'https://app.example.com' },
        }),
      );
      assert.equal(preflight.status, 204);
      assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), 'https://app.example.com');
      assert.ok(varyIncludesOrigin(preflight.headers));
    },
  );
});

test('without CORS_ALLOWED_ORIGINS the Pages Function still sends Access-Control-Allow-Origin: *', async () => {
  const upstreamPath = '/r/corsdefault/hot.json?limit=2';
  const directUrl = `https://www.reddit.com${upstreamPath}`;
  const cache = createMockCache();

  await withMocks(
    {
      cache,
      fetchImpl: async (input) => {
        if (String(input) === directUrl) {
          return Response.json(listingPayload('corsd1'));
        }

        return new Response('unexpected upstream call', { status: 503 });
      },
    },
    async () => {
      // Unset variable, arbitrary Origin header present.
      const waited = [];
      const response = await onRequest(
        makeContext({
          url: pageUrl(upstreamPath),
          path: upstreamPathToParams(upstreamPath).path,
          env: BASE_ENV,
          waited,
          headers: { Origin: 'https://anything.example' },
        }),
      );
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('Access-Control-Allow-Origin'), '*');
      await response.text();
      await Promise.all(waited);

      // Empty/whitespace-only variable behaves the same, including on an edge hit.
      const emptyWaited = [];
      const emptyResponse = await onRequest(
        makeContext({
          url: pageUrl(upstreamPath),
          path: upstreamPathToParams(upstreamPath).path,
          env: { ...BASE_ENV, CORS_ALLOWED_ORIGINS: ' , ' },
          waited: emptyWaited,
          headers: { Origin: 'https://anything.example' },
        }),
      );
      assert.equal(emptyResponse.headers.get('Access-Control-Allow-Origin'), '*');
      await emptyResponse.text();
      await Promise.all(emptyWaited);
    },
  );
});
