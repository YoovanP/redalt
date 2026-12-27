import { getRedditProxyStatus, type RedditProxyEnv } from '../../api/redditProxy.js';

type PagesFunctionContext = {
  request: Request;
  env?: RedditProxyEnv;
};

// Same allowlist semantics as functions/api/reddit/[[path]].ts and
// fly-proxy/server.mjs: unset/empty means wildcard; otherwise only matching
// origins are reflected, with Vary: Origin.
function withCors(headers: HeadersInit = {}, env?: RedditProxyEnv, origin?: string | null): Headers {
  const merged = new Headers(headers);
  const allowedOrigins = (env?.CORS_ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);

  if (allowedOrigins.length === 0) {
    merged.set('Access-Control-Allow-Origin', '*');
  } else {
    merged.set('Vary', 'Origin');

    if (origin && allowedOrigins.includes(origin)) {
      merged.set('Access-Control-Allow-Origin', origin);
    } else {
      merged.delete('Access-Control-Allow-Origin');
    }
  }

  merged.set('Access-Control-Allow-Methods', 'GET, OPTIONS');
  merged.set('Access-Control-Allow-Headers', 'Content-Type, Accept');

  return merged;
}

export function onRequest(context: PagesFunctionContext): Response {
  const origin = context.request.headers.get('Origin');

  if (context.request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: withCors({}, context.env, origin),
    });
  }

  if (context.request.method !== 'GET') {
    return new Response('Method not allowed', {
      status: 405,
      headers: withCors({
        Allow: 'GET, OPTIONS',
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
      }, context.env, origin),
    });
  }

  return new Response(JSON.stringify(getRedditProxyStatus(context.env)), {
    status: 200,
    headers: withCors({
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    }, context.env, origin),
  });
}
