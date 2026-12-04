// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { handleApiRequest, type Env, type Fetcher, type Wait } from './proxy';

const ORIGIN = 'https://drive-time.unit42.fr';
const KEY = 'server-secret';
const SAME_ORIGIN = { 'Sec-Fetch-Site': 'same-origin' };
const ROUTE = '/api/routing/1/calculateRoute/45.764043,4.835659:48.856614,2.352222/json';
const SUGGEST = '/api/places/suggest';
const DETAILS = '/api/places/details/pois/vQhuXLaNOn8wSq_49yK02w';
const SESSION = '3f1c2d4e-5a6b-4c7d-8e9f-0a1b2c3d4e5f';

function makeEnv(overrides: Partial<Env> = {}): Env {
  return {
    TOMTOM_API_KEY: KEY,
    API_RATE_LIMITER: { limit: () => Promise.resolve({ success: true }) },
    ...overrides,
  };
}

function upstreamOk() {
  return vi.fn<Fetcher>(() =>
    Promise.resolve(
      new Response('{"ok":true}', { headers: { 'Content-Type': 'application/json' } }),
    ),
  );
}

interface CallOptions {
  method?: string;
  headers?: Record<string, string>;
  env?: Env;
  fetchImpl?: ReturnType<typeof upstreamOk>;
  wait?: Wait;
}

async function call(
  path: string,
  {
    method = 'GET',
    headers = SAME_ORIGIN,
    env = makeEnv(),
    fetchImpl = upstreamOk(),
    wait = () => Promise.resolve(),
  }: CallOptions = {},
) {
  const response = await handleApiRequest(
    new Request(`${ORIGIN}${path}`, { method, headers }),
    env,
    fetchImpl,
    wait,
  );
  return { response, fetchImpl };
}

function upstreamInit(fetchImpl: ReturnType<typeof upstreamOk>): RequestInit {
  return fetchImpl.mock.calls[0]?.[1] ?? {};
}

function upstreamUrl(fetchImpl: ReturnType<typeof upstreamOk>): URL {
  const first = fetchImpl.mock.calls[0];
  if (first === undefined) throw new Error('TomTom was not called');
  return new URL(first[0]);
}

describe('handleApiRequest', () => {
  it('maps a routing call to TomTom and adds the server key', async () => {
    const { response, fetchImpl } = await call(
      `${ROUTE}?departAt=2026-11-10T09:00:00%2B01:00&traffic=true&routeType=fastest`,
    );
    const url = upstreamUrl(fetchImpl);
    expect(response.status).toBe(200);
    expect(url.origin + url.pathname).toBe(
      'https://api.tomtom.com/routing/1/calculateRoute/45.764043,4.835659:48.856614,2.352222/json',
    );
    expect(url.searchParams.get('departAt')).toBe('2026-11-10T09:00:00+01:00');
    expect(url.searchParams.get('traffic')).toBe('true');
    expect(url.searchParams.get('key')).toBe(KEY);
  });

  it('never forwards a key supplied by the client', async () => {
    const { fetchImpl } = await call(`${ROUTE}?key=attacker&traffic=true`);
    expect(upstreamUrl(fetchImpl).searchParams.getAll('key')).toEqual([KEY]);
  });

  it('drops params outside the endpoint allowlist', async () => {
    const route = await call(`${ROUTE}?traffic=true&avoid=tollRoads&limit=100&typeahead=true`);
    expect([...upstreamUrl(route.fetchImpl).searchParams.keys()].sort()).toEqual([
      'key',
      'traffic',
    ]);
  });

  it.each([
    '/',
    '/index.html',
    '/api',
    '/api/other',
    '/api/routing/1/calculateRoute/45.7,4.8:48.8,2.3/xml',
    '/api/routing/1/calculateRoute/a,b:c,d/json',
    '/api/routing/1/calculateRoute/45.7,4.8:48.8,2.3/json/extra',
    '/api/routing/1/calculateRoute/../../other/json',
    '/api/search/2/search/lyon.json',
    '/api/places/discover',
    '/api/places/suggest/extra',
    '/api/places/details/pois',
    '/api/places/details/POIS/abc',
    '/api/places/details/pois/a%2Fb',
    '/api/places/details/pois/../../other',
    `/api/places/details/pois/${'a'.repeat(65)}`,
  ])('answers 404 without calling TomTom for %s', async (path) => {
    const { response, fetchImpl } = await call(path);
    expect(response.status).toBe(404);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each(['POST', 'PUT', 'DELETE', 'PATCH'])('answers 405 for %s', async (method) => {
    const { response, fetchImpl } = await call(ROUTE, { method });
    expect(response.status).toBe(405);
    expect(response.headers.get('Allow')).toBe('GET');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each([
    ['no origin headers', {}],
    ['cross-site fetch', { 'Sec-Fetch-Site': 'cross-site' }],
    ['same-site fetch', { 'Sec-Fetch-Site': 'same-site' }],
    ['address bar navigation', { 'Sec-Fetch-Site': 'none' }],
    ['foreign Origin', { Origin: 'https://evil.example' }],
  ])('answers 403 for %s', async (_label, headers) => {
    const { response, fetchImpl } = await call(ROUTE, { headers });
    expect(response.status).toBe(403);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('accepts an Origin header equal to its own origin', async () => {
    const { response } = await call(ROUTE, { headers: { Origin: ORIGIN } });
    expect(response.status).toBe(200);
  });

  it.each([undefined, '', '   '])('answers 503 when the secret is %j', async (secret) => {
    const { response, fetchImpl } = await call(ROUTE, {
      env: makeEnv({ TOMTOM_API_KEY: secret }),
    });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: 'proxy-not-configured' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('passes TomTom status, body and content type through, and nothing else', async () => {
    const fetchImpl = vi.fn<Fetcher>(() =>
      Promise.resolve(
        new Response('{"detailedError":{"code":"NO_ROUTE_FOUND"}}', {
          status: 400,
          headers: {
            'Content-Type': 'application/json;charset=UTF-8',
            'Access-Control-Allow-Origin': '*',
            'Tracking-ID': 'abc',
          },
        }),
      ),
    );
    const { response } = await call(ROUTE, { fetchImpl });
    expect(response.status).toBe(400);
    expect(await response.text()).toBe('{"detailedError":{"code":"NO_ROUTE_FOUND"}}');
    expect(response.headers.get('Content-Type')).toBe('application/json;charset=UTF-8');
    expect(response.headers.get('Access-Control-Allow-Origin')).toBeNull();
    expect(response.headers.get('Tracking-ID')).toBeNull();
  });

  it('answers 429 when the caller is over the rate limit, keyed by client IP', async () => {
    const limit = vi.fn(() => Promise.resolve({ success: false }));
    const { response, fetchImpl } = await call(ROUTE, {
      headers: { ...SAME_ORIGIN, 'CF-Connecting-IP': '203.0.113.7' },
      env: makeEnv({ API_RATE_LIMITER: { limit } }),
    });
    expect(response.status).toBe(429);
    expect(limit).toHaveBeenCalledWith({ key: '203.0.113.7' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('does not spend rate-limit budget on rejected requests', async () => {
    const limit = vi.fn(() => Promise.resolve({ success: true }));
    const env = makeEnv({ API_RATE_LIMITER: { limit } });
    await call('/api/other', { env });
    await call(ROUTE, { env, headers: {} });
    await call(ROUTE, { env, method: 'POST' });
    expect(limit).not.toHaveBeenCalled();
  });

  it('answers 502 when TomTom cannot be reached', async () => {
    const fetchImpl = vi.fn<Fetcher>(() => Promise.reject(new TypeError('fetch failed')));
    const { response } = await call(ROUTE, { fetchImpl });
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: 'upstream-unreachable' });
  });

  describe('QPS collisions', () => {
    function sequence(...responses: Response[]) {
      const queue = [...responses];
      return vi.fn<Fetcher>(() => {
        const next = queue.shift();
        return Promise.resolve(next ?? new Response('exhausted', { status: 500 }));
      });
    }
    const ok = () =>
      new Response('{"ok":true}', { headers: { 'Content-Type': 'application/json' } });

    it('retries a 429 and returns the later success', async () => {
      const fetchImpl = sequence(new Response('', { status: 429 }), ok());
      const wait = vi.fn<Wait>(() => Promise.resolve());
      const { response } = await call(ROUTE, { fetchImpl, wait });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ok: true });
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      expect(wait).toHaveBeenCalledTimes(1);
      const [delay] = wait.mock.calls[0] ?? [];
      expect(delay).toBeGreaterThanOrEqual(300);
      expect(delay).toBeLessThan(600);
    });

    it('retries a 403 whose body names the QPS limit', async () => {
      const fetchImpl = sequence(
        new Response('<h1>Developer Over Qps</h1>', { status: 403 }),
        ok(),
      );
      const { response } = await call(ROUTE, { fetchImpl });
      expect(response.status).toBe(200);
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    });

    it('passes a 403 that is not a limit straight through, body intact', async () => {
      const fetchImpl = sequence(new Response('<h1>Forbidden</h1>', { status: 403 }), ok());
      const { response } = await call(ROUTE, { fetchImpl });
      expect(response.status).toBe(403);
      expect(await response.text()).toBe('<h1>Forbidden</h1>');
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    });

    it('gives up after two retries and hands the last limit response to the client', async () => {
      const fetchImpl = sequence(
        new Response('', { status: 429 }),
        new Response('', { status: 429 }),
        new Response('still limited', { status: 429 }),
        ok(),
      );
      const { response } = await call(ROUTE, { fetchImpl });
      expect(response.status).toBe(429);
      expect(await response.text()).toBe('still limited');
      expect(fetchImpl).toHaveBeenCalledTimes(3);
    });
  });

  describe('places', () => {
    function headerOf(fetchImpl: ReturnType<typeof upstreamOk>, name: string): string | null {
      return new Headers(upstreamInit(fetchImpl).headers).get(name);
    }

    it('turns a suggest call into an Orbis POST with the key in headers only', async () => {
      const { response, fetchImpl } = await call(
        `${SUGGEST}?q=gare%20lyon&lat=45.76&lon=4.83&lang=fr-FR&session=${SESSION}&key=attacker&maxResults=10`,
      );
      expect(response.status).toBe(200);
      const url = upstreamUrl(fetchImpl);
      expect(url.toString()).toBe('https://api.tomtom.com/maps/orbis/places/suggest');
      const init = upstreamInit(fetchImpl);
      expect(init.method).toBe('POST');
      expect(JSON.parse(String(init.body))).toEqual({
        query: 'gare lyon',
        maxResults: 6,
        preferences: { geometry: { type: 'point', coordinates: [4.83, 45.76] } },
      });
      expect(headerOf(fetchImpl, 'TomTom-Api-Key')).toBe(KEY);
      expect(headerOf(fetchImpl, 'TomTom-Api-Version')).toBe('3');
      expect(headerOf(fetchImpl, 'Attributes')).toBe('results(id,type,title,subtitles)');
      expect(headerOf(fetchImpl, 'Accept-Language')).toBe('fr-FR');
      expect(headerOf(fetchImpl, 'Session-Id')).toBe(SESSION);
      expect(headerOf(fetchImpl, 'Content-Type')).toBe('application/json');
    });

    it('suggests without a bias, language or session when none is given', async () => {
      const { fetchImpl } = await call(`${SUGGEST}?q=lyon`);
      expect(JSON.parse(String(upstreamInit(fetchImpl).body))).toEqual({
        query: 'lyon',
        maxResults: 6,
      });
      expect(headerOf(fetchImpl, 'Accept-Language')).toBeNull();
      expect(headerOf(fetchImpl, 'Session-Id')).toBeNull();
    });

    it('turns a details call into an Orbis GET asking only for what the app reads', async () => {
      const { response, fetchImpl } = await call(`${DETAILS}?lang=en-GB&session=${SESSION}`);
      expect(response.status).toBe(200);
      expect(upstreamUrl(fetchImpl).toString()).toBe(
        'https://api.tomtom.com/maps/orbis/places/details/pois/vQhuXLaNOn8wSq_49yK02w',
      );
      expect(upstreamInit(fetchImpl).method).toBeUndefined();
      expect(headerOf(fetchImpl, 'TomTom-Api-Key')).toBe(KEY);
      expect(headerOf(fetchImpl, 'Attributes')).toBe('id,type,title,subtitles,position');
      expect(headerOf(fetchImpl, 'Accept-Language')).toBe('en-GB');
    });

    it.each([
      ['a missing query', `${SUGGEST}`],
      ['a blank query', `${SUGGEST}?q=%20%20`],
      ['an oversized query', `${SUGGEST}?q=${'a'.repeat(301)}`],
      ['a lone latitude', `${SUGGEST}?q=lyon&lat=45.7`],
      ['a latitude out of range', `${SUGGEST}?q=lyon&lat=91&lon=4`],
      ['a non-numeric longitude', `${SUGGEST}?q=lyon&lat=45&lon=abc`],
      ['a malformed language', `${SUGGEST}?q=lyon&lang=fr`],
      ['a header-injecting language', `${SUGGEST}?q=lyon&lang=fr-FR%0d%0aX-Evil:1`],
      ['a session that is not a UUID', `${SUGGEST}?q=lyon&session=abc`],
      ['a details call with a bad session', `${DETAILS}?session=abc`],
    ])('answers 400 without calling TomTom for %s', async (_label, path) => {
      const { response, fetchImpl } = await call(path);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: 'bad-request' });
      expect(fetchImpl).not.toHaveBeenCalled();
    });

    it('does not spend rate-limit budget on a malformed places call', async () => {
      const limit = vi.fn(() => Promise.resolve({ success: true }));
      await call(`${SUGGEST}?q=`, { env: makeEnv({ API_RATE_LIMITER: { limit } }) });
      expect(limit).not.toHaveBeenCalled();
    });

    it('retries an Orbis 429 on the same POST body', async () => {
      const queue = [new Response('', { status: 429 }), new Response('{"results":[]}')];
      const fetchImpl = vi.fn<Fetcher>(() =>
        Promise.resolve(queue.shift() ?? new Response('', { status: 500 })),
      );
      const { response } = await call(`${SUGGEST}?q=lyon`, { fetchImpl });
      expect(response.status).toBe(200);
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      expect(fetchImpl.mock.calls[1]?.[1]?.body).toBe(fetchImpl.mock.calls[0]?.[1]?.body);
    });
  });
});
