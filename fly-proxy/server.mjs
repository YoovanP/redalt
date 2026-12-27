import http from 'node:http';

const { getRedditProxyStatus, handleRedditProxyRequest, isAllowedRedditPath, REDDIT_PROXY_USER_AGENT } = await import(
  new URL('../api/redditProxy.ts', import.meta.url).href,
);

const PORT = Number(process.env.PORT ?? 8080);
const HOST = process.env.HOST ?? '0.0.0.0';
const USER_AGENT = process.env.REDDIT_PROXY_USER_AGENT?.trim() || REDDIT_PROXY_USER_AGENT;
const MIRROR_ENABLED = process.env.ENABLE_MIRROR_FALLBACK?.toLowerCase() === 'true';
const REDDIT_PROXY_PREFIX = '/api/reddit';
// Optional comma-separated origin allowlist. Empty/unset means "*" so the
// default https://redalt.pages.dev frontend works out of the box. When an
// allowlist is set, a matching Origin is reflected and Vary: Origin is added;
// non-matching origins get no Access-Control-Allow-Origin header at all.
const CORS_ALLOWED_ORIGINS = (process.env.CORS_ALLOWED_ORIGINS ?? '')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);
const CORS_ALLOW_ALL = CORS_ALLOWED_ORIGINS.length === 0;

// Append to Vary instead of overwriting so a Vary the gateway response
// already carried (e.g. Accept-Encoding) survives; deduplicated,
// case-insensitive.
function mergeVary(headers, value) {
  const existing = headers.get('Vary');
  const tokens = existing ? existing.split(',').map((token) => token.trim()).filter(Boolean) : [];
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

function corsHeaders(origin) {
  const headers = new Headers();

  if (CORS_ALLOW_ALL) {
    headers.set('Access-Control-Allow-Origin', '*');
  } else if (origin && CORS_ALLOWED_ORIGINS.includes(origin)) {
    headers.set('Access-Control-Allow-Origin', origin);
  }

  headers.set('Access-Control-Allow-Methods', 'GET, OPTIONS');
  headers.set('Access-Control-Allow-Headers', 'Content-Type, Accept');
  return headers;
}

function withCors(headers = new Headers(), origin) {
  const merged = new Headers(headers);

  for (const [key, value] of corsHeaders(origin).entries()) {
    merged.set(key, value);
  }

  if (!CORS_ALLOW_ALL) {
    mergeVary(merged, 'Origin');
  }

  return merged;
}

function buildUpstreamPath(url) {
  if (!url.pathname.startsWith(REDDIT_PROXY_PREFIX)) {
    return null;
  }

  const upstreamPath = url.pathname.slice(REDDIT_PROXY_PREFIX.length) || '/';
  const normalizedPath = upstreamPath.startsWith('/') ? upstreamPath : `/${upstreamPath}`;
  return `${normalizedPath}${url.search}`;
}

function isConsumedBodyError(error) {
  return error instanceof TypeError && String(error.message || error).includes('Body is unusable');
}

async function readResponseBody(response) {
  if (!response.body) {
    return null;
  }

  return Buffer.from(await response.arrayBuffer());
}

async function sendResponse(res, response, origin) {
  const headers = withCors(response.headers, origin);
  const body = await readResponseBody(response);

  res.writeHead(response.status, Object.fromEntries(headers.entries()));
  res.end(body ?? undefined);
}

function requestOrigin(req) {
  return typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
}

async function proxyRequest(req, res) {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
  const origin = requestOrigin(req);

  if (req.method === 'OPTIONS') {
    await sendResponse(res, new Response(null, { status: 204 }), origin);
    return;
  }

  if (req.method !== 'GET') {
    await sendResponse(
      res,
      new Response('Method not allowed', {
        status: 405,
        headers: {
          Allow: 'GET, OPTIONS',
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'no-store',
        },
      }),
      origin,
    );
    return;
  }

  if (url.pathname === '/healthz') {
    await sendResponse(
      res,
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        },
      }),
      origin,
    );
    return;
  }

  if (url.pathname === '/api/status' || url.pathname === '/status') {
    await sendResponse(
      res,
      new Response(JSON.stringify(getRedditProxyStatus(process.env, { enableMirrorFallback: MIRROR_ENABLED })), {
        status: 200,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        },
      }),
      origin,
    );
    return;
  }

  const upstreamPath = buildUpstreamPath(url);

  if (!upstreamPath || !isAllowedRedditPath(upstreamPath)) {
    await sendResponse(
      res,
      new Response('Invalid Reddit path', {
        status: 400,
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'no-store',
        },
      }),
      origin,
    );
    return;
  }

  const proxyOptions = {
    userAgentFallback: USER_AGENT,
    enableMirrorFallback: MIRROR_ENABLED,
  };

  let response = await handleRedditProxyRequest(upstreamPath, process.env, proxyOptions);
  let body = null;

  try {
    body = await readResponseBody(response);
  } catch (error) {
    if (!isConsumedBodyError(error)) {
      throw error;
    }

    // Successful JSON responses are cached by the shared core before returning.
    // Replaying the same request here converts a one-off consumed stream into a fresh cached response.
    response = await handleRedditProxyRequest(upstreamPath, process.env, proxyOptions);
    body = await readResponseBody(response);
  }

  const headers = withCors(response.headers, origin);
  res.writeHead(response.status, Object.fromEntries(headers.entries()));
  res.end(body ?? undefined);
}

const server = http.createServer((req, res) => {
  proxyRequest(req, res).catch(async (error) => {
    console.error('Proxy error:', error);
    await sendResponse(
      res,
      new Response(JSON.stringify({
        error: 'proxy_failure',
        message: 'The Reddit gateway failed before a response was available. Please try again.',
        retryable: true,
      }), {
        status: 502,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        },
      }),
      requestOrigin(req),
    );
  });
});

server.listen(PORT, HOST, () => {
  console.log(`RedAlt proxy listening on http://${HOST}:${PORT}`);
});
