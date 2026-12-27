import { getRedditProxyStatus, type RedditProxyEnv } from './redditProxy.js';

type VercelRequestLike = {
  method?: string;
  headers?: Record<string, string | string[] | undefined>;
};

type VercelResponseLike = {
  setHeader(name: string, value: string): void;
  status(code: number): {
    send(body: string): void;
  };
};

function requestOrigin(req: VercelRequestLike): string | undefined {
  const value = req.headers?.origin;

  if (typeof value === 'string') {
    return value;
  }

  return Array.isArray(value) ? value[0] : undefined;
}

// Same allowlist semantics as the Pages Function and the Node gateway:
// unset/empty means wildcard; otherwise only matching origins are reflected,
// with Vary: Origin.
function setCorsHeaders(req: VercelRequestLike, res: VercelResponseLike): void {
  const allowedOrigins = (process.env.CORS_ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);

  if (allowedOrigins.length === 0) {
    res.setHeader('Access-Control-Allow-Origin', '*');
  } else {
    res.setHeader('Vary', 'Origin');

    const origin = requestOrigin(req);

    if (origin && allowedOrigins.includes(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
    }
  }

  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept');
}

export default function handler(req: VercelRequestLike, res: VercelResponseLike): void {
  const method = (req.method ?? 'GET').toUpperCase();
  setCorsHeaders(req, res);

  if (method === 'OPTIONS') {
    res.status(204).send('');
    return;
  }

  if (method !== 'GET') {
    res.setHeader('Allow', 'GET, OPTIONS');
    res.status(405).send('Method not allowed');
    return;
  }

  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).send(JSON.stringify(getRedditProxyStatus(process.env as RedditProxyEnv)));
}
