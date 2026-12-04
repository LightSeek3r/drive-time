const UPSTREAM = 'https://api.tomtom.com/';

const COORD = String.raw`-?\d{1,3}(?:\.\d{1,8})?`;
const ROUTE_PARAMS = ['departAt', 'traffic', 'computeTravelTimeFor', 'routeType', 'travelMode'];

const SUGGEST_MAX_RESULTS = 6;
const QUERY_MAX_LENGTH = 300;
const LANGUAGE = /^[a-z]{2,3}-[A-Z]{2}$/;
// Orbis wants a v4 or v7 UUID; anything else would be a 400 from TomTom, so reject it here.
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[47][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SUGGEST_ATTRIBUTES = 'results(id,type,title,subtitles)';
const DETAILS_ATTRIBUTES = 'id,type,title,subtitles,position';

interface Upstream {
  url: string;
  init?: RequestInit;
}

interface Endpoint {
  pattern: RegExp;
  /** Maps a matched request to the one TomTom call it may trigger; null when its params are invalid. */
  build(match: RegExpExecArray, params: URLSearchParams, apiKey: string): Upstream | null;
}

// Only the calls the app makes, so the key cannot be spent on any other TomTom endpoint. Each one is rebuilt
// from validated params: nothing from the client's request is forwarded as is.
const ENDPOINTS: readonly Endpoint[] = [
  {
    pattern: new RegExp(
      `^/api/routing/1/calculateRoute/(${COORD},${COORD}:${COORD},${COORD})/json$`,
    ),
    build(match, params, apiKey) {
      const url = new URL(`routing/1/calculateRoute/${match[1]}/json`, UPSTREAM);
      for (const name of ROUTE_PARAMS) {
        const value = params.get(name);
        if (value !== null) url.searchParams.set(name, value);
      }
      url.searchParams.set('key', apiKey);
      return { url: url.toString() };
    },
  },
  {
    pattern: /^\/api\/places\/suggest$/,
    build(_match, params, apiKey) {
      const query = params.get('q')?.trim() ?? '';
      if (query === '' || query.length > QUERY_MAX_LENGTH) return null;
      const headers = orbisHeaders(params, apiKey, SUGGEST_ATTRIBUTES);
      const near = nearPoint(params);
      if (headers === null || near === null) return null;
      headers.set('Content-Type', 'application/json');
      const body = {
        query,
        maxResults: SUGGEST_MAX_RESULTS,
        ...(near !== undefined && {
          preferences: { geometry: { type: 'point', coordinates: [near.lon, near.lat] } },
        }),
      };
      return {
        url: new URL('maps/orbis/places/suggest', UPSTREAM).toString(),
        init: { method: 'POST', headers, body: JSON.stringify(body) },
      };
    },
  },
  {
    pattern: /^\/api\/places\/details\/([a-z]{3,20})\/([A-Za-z0-9_-]{1,64})$/,
    build(match, params, apiKey) {
      const headers = orbisHeaders(params, apiKey, DETAILS_ATTRIBUTES);
      if (headers === null) return null;
      const path = `maps/orbis/places/details/${match[1]}/${match[2]}`;
      return { url: new URL(path, UPSTREAM).toString(), init: { headers } };
    },
  },
];

/** Key, version and field selection live in headers for Orbis; `lang` and `session` are the only client inputs. */
function orbisHeaders(params: URLSearchParams, apiKey: string, attributes: string): Headers | null {
  const lang = params.get('lang');
  const session = params.get('session');
  if (lang !== null && !LANGUAGE.test(lang)) return null;
  if (session !== null && !SESSION_ID.test(session)) return null;
  const headers = new Headers({
    'TomTom-Api-Key': apiKey,
    'TomTom-Api-Version': '3',
    Attributes: attributes,
  });
  if (lang !== null) headers.set('Accept-Language', lang);
  if (session !== null) headers.set('Session-Id', session);
  return headers;
}

/** `undefined` when no bias was asked for, `null` when it was malformed. */
function nearPoint(params: URLSearchParams): { lat: number; lon: number } | null | undefined {
  const rawLat = params.get('lat');
  const rawLon = params.get('lon');
  if (rawLat === null && rawLon === null) return undefined;
  if (rawLat === null || rawLon === null) return null;
  const lat = Number(rawLat);
  const lon = Number(rawLon);
  const valid =
    Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
  return valid ? { lat, lon } : null;
}

export type Fetcher = (input: string, init?: RequestInit) => Promise<Response>;
export type Wait = (ms: number) => Promise<void>;

// TomTom's free QPS is per key and per product (Routing 5, Places Search 5), shared by every visitor, so two
// people refreshing together collide. A short jittered retry here absorbs that before the client sees it.
const QPS_RETRY_DELAYS_MS: readonly number[] = [300, 700];
const QPS_RETRY_JITTER_MS = 300;
// Same signal the client maps to `rate-limited`: 429, or a 403 whose body names the limit.
const QPS_403 = /limit|qps|quota/i;

export interface Env {
  TOMTOM_API_KEY?: string;
  API_RATE_LIMITER: { limit(options: { key: string }): Promise<{ success: boolean }> };
}

function json(body: unknown, status: number, headers: Record<string, string> = {}): Response {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store', ...headers } });
}

// A speed bump against other sites embedding the proxy: non-browser clients can forge both headers.
// The rate limit is the real guard.
function isSameOrigin(request: Request, url: URL): boolean {
  const site = request.headers.get('Sec-Fetch-Site');
  if (site !== null) return site === 'same-origin';
  return request.headers.get('Origin') === url.origin;
}

const defaultWait: Wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function isOverQps(response: Response): Promise<boolean> {
  if (response.status === 429) return true;
  // Clone so the body is still intact if this turns out to be a different 403 (bad key) to pass through.
  return response.status === 403 && QPS_403.test(await response.clone().text());
}

export async function handleApiRequest(
  request: Request,
  env: Env,
  fetchImpl: Fetcher = fetch,
  wait: Wait = defaultWait,
): Promise<Response> {
  if (request.method !== 'GET') return json({ error: 'method-not-allowed' }, 405, { Allow: 'GET' });

  const url = new URL(request.url);
  let endpoint: Endpoint | undefined;
  let match: RegExpExecArray | null = null;
  for (const candidate of ENDPOINTS) {
    match = candidate.pattern.exec(url.pathname);
    if (match !== null) {
      endpoint = candidate;
      break;
    }
  }
  if (endpoint === undefined || match === null) return json({ error: 'not-found' }, 404);

  if (!isSameOrigin(request, url)) return json({ error: 'forbidden' }, 403);

  const apiKey = env.TOMTOM_API_KEY?.trim();
  if (!apiKey) return json({ error: 'proxy-not-configured' }, 503);

  const upstreamCall = endpoint.build(match, url.searchParams, apiKey);
  if (upstreamCall === null) return json({ error: 'bad-request' }, 400);

  const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
  const { success } = await env.API_RATE_LIMITER.limit({ key: ip });
  if (!success) return json({ error: 'rate-limited' }, 429, { 'Retry-After': '60' });

  let upstream: Response;
  try {
    upstream = await fetchImpl(upstreamCall.url, upstreamCall.init);
    for (const delay of QPS_RETRY_DELAYS_MS) {
      if (!(await isOverQps(upstream))) break;
      await wait(delay + Math.random() * QPS_RETRY_JITTER_MS);
      upstream = await fetchImpl(upstreamCall.url, upstreamCall.init);
    }
  } catch {
    return json({ error: 'upstream-unreachable' }, 502);
  }

  // Copy only the content type: TomTom's other headers (CORS, tracking ids) mean nothing to our own origin.
  const headers = new Headers({ 'Cache-Control': 'no-store' });
  const contentType = upstream.headers.get('Content-Type');
  if (contentType !== null) headers.set('Content-Type', contentType);
  return new Response(upstream.body, { status: upstream.status, headers });
}
