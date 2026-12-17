import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RouteRequest } from './trafficProvider';
import { ProviderError } from './trafficProvider';
import { createTomTomProvider } from './tomtom';
import error401 from './__fixtures__/error-401.json';
import error403 from './__fixtures__/error-403.xml?raw';
import error403Quota from './__fixtures__/error-403-quota.xml?raw';
import error429 from './__fixtures__/error-429.xml?raw';
import routeBadInput from './__fixtures__/route-bad-input.json';
import routeEmpty from './__fixtures__/route-empty.json';
import routeMalformed from './__fixtures__/route-malformed.json';
import routeMapMatching from './__fixtures__/route-map-matching-failure.json';
import routeNoRoute from './__fixtures__/route-no-route.json';
import routeNoFreeFlow from './__fixtures__/route-success-no-freeflow.json';
import routeSuccess from './__fixtures__/route-success.json';
import detailsMalformed from './__fixtures__/details-malformed.json';
import detailsSuccess from './__fixtures__/details-success.json';
import suggestEmpty from './__fixtures__/suggest-empty.json';
import suggestMalformed from './__fixtures__/suggest-malformed.json';
import suggestSuccess from './__fixtures__/suggest-success.json';

const routeRequest: RouteRequest = {
  from: { lat: 45.76, lon: 4.83 },
  to: { lat: 45.7606, lon: 4.8595 },
  departAt: new Date('2026-11-10T08:15:00+01:00'),
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function xml(body: string, status: number): Response {
  return new Response(body, { status, headers: { 'content-type': 'text/xml' } });
}

function fakeFetch(respond: () => Response | Promise<Response>) {
  const urls: string[] = [];
  const fetchImpl: typeof fetch = async (input) => {
    urls.push(String(input));
    return respond();
  };
  return { fetchImpl, urls };
}

async function rejection(promise: Promise<unknown>): Promise<ProviderError> {
  const error: unknown = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  if (!(error instanceof ProviderError))
    throw new Error(`expected ProviderError, got ${String(error)}`);
  return error;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('createTomTomProvider().route', () => {
  it('maps a successful route summary', async () => {
    const { fetchImpl } = fakeFetch(() => json(routeSuccess));
    const provider = createTomTomProvider({ fetchImpl });
    await expect(provider.route(routeRequest)).resolves.toEqual({
      durationSec: 1563,
      freeFlowSec: 1180,
      distanceM: 12840,
      historicSec: 1540,
      liveSec: 1563,
    });
  });

  it('drops a malformed historic or live figure instead of failing the route', async () => {
    const broken = structuredClone(routeSuccess);
    const summary = broken.routes[0]!.summary as Record<string, unknown>;
    summary.historicTrafficTravelTimeInSeconds = 'n/a';
    summary.liveTrafficIncidentsTravelTimeInSeconds = -5;
    const { fetchImpl } = fakeFetch(() => json(broken));
    await expect(createTomTomProvider({ fetchImpl }).route(routeRequest)).resolves.toEqual({
      durationSec: 1563,
      freeFlowSec: 1180,
      distanceM: 12840,
    });
  });

  it('falls back to durationSec when noTrafficTravelTimeInSeconds is absent', async () => {
    const { fetchImpl } = fakeFetch(() => json(routeNoFreeFlow));
    const provider = createTomTomProvider({ fetchImpl });
    await expect(provider.route(routeRequest)).resolves.toEqual({
      durationSec: 120,
      freeFlowSec: 120,
      distanceM: 900,
    });
  });

  it('builds the documented URL with departAt percent-encoded, offset "+" as %2B', async () => {
    const { fetchImpl, urls } = fakeFetch(() => json(routeSuccess));
    await createTomTomProvider({ fetchImpl }).route(routeRequest);

    expect(urls).toHaveLength(1);
    const raw = urls[0]!;
    expect(raw).toContain('departAt=2026-11-10T08%3A15%3A00%2B01%3A00');
    expect(raw).not.toContain('+01');
    const url = new URL(raw);
    expect(url.origin).toBe(location.origin);
    expect(url.pathname).toBe(
      '/api/routing/1/calculateRoute/45.760000,4.830000:45.760600,4.859500/json',
    );
    expect(Object.fromEntries(url.searchParams)).toEqual({
      departAt: '2026-11-10T08:15:00+01:00',
      traffic: 'true',
      computeTravelTimeFor: 'all',
      routeType: 'fastest',
      travelMode: 'car',
    });
  });

  it('sends the departAt offset in force at that instant (summer time)', async () => {
    const { fetchImpl, urls } = fakeFetch(() => json(routeSuccess));
    await createTomTomProvider({ fetchImpl }).route({
      ...routeRequest,
      departAt: new Date('2026-10-25T00:45:00Z'),
    });
    expect(new URL(urls[0]!).searchParams.get('departAt')).toBe('2026-10-25T02:45:00+02:00');
  });

  it('passes the abort signal to fetch', async () => {
    const seen: (AbortSignal | null | undefined)[] = [];
    const fetchImpl: typeof fetch = async (_input, init) => {
      seen.push(init?.signal);
      return json(routeSuccess);
    };
    const controller = new AbortController();
    await createTomTomProvider({ fetchImpl }).route({
      ...routeRequest,
      signal: controller.signal,
    });
    expect(seen).toEqual([controller.signal]);
  });

  it.each([
    ['401 (observed live)', () => json(error401, 401), 'unavailable'],
    ['403 not authorized', () => xml(error403, 403), 'unavailable'],
    ['403 quota exceeded', () => xml(error403Quota, 403), 'rate-limited'],
    [
      '503 from the proxy (no key configured)',
      () => json({ error: 'proxy-not-configured' }, 503),
      'unavailable',
    ],
    [
      '403 from the proxy (request not same-origin)',
      () => json({ error: 'forbidden' }, 403),
      'forbidden',
    ],
    [
      '502 from the proxy (TomTom unreachable)',
      () => json({ error: 'upstream-unreachable' }, 502),
      'server',
    ],
    ['429', () => xml(error429, 429), 'rate-limited'],
    ['400 NO_ROUTE_FOUND', () => json(routeNoRoute, 400), 'no-route'],
    ['400 MAP_MATCHING_FAILURE', () => json(routeMapMatching, 400), 'no-route'],
    ['200 with empty routes', () => json(routeEmpty), 'no-route'],
    ['400 BAD_INPUT', () => json(routeBadInput, 400), 'unknown'],
    ['404 non-JSON body', () => xml('<h1>Not Found</h1>', 404), 'unknown'],
    ['500', () => json({}, 500), 'server'],
    ['malformed summary', () => json(routeMalformed), 'unknown'],
    ['invalid JSON', () => new Response('{"routes": [', { status: 200 }), 'unknown'],
  ] as const)('maps %s to %s', async (_label, respond, kind) => {
    const { fetchImpl } = fakeFetch(respond);
    const error = await rejection(createTomTomProvider({ fetchImpl }).route(routeRequest));
    expect(error.kind).toBe(kind);
  });

  it('maps a fetch TypeError while the browser is online to network, not offline', async () => {
    const fetchImpl: typeof fetch = async () => {
      throw new TypeError('Failed to fetch');
    };
    const error = await rejection(createTomTomProvider({ fetchImpl }).route(routeRequest));
    expect(error.kind).toBe('network');
  });

  it('maps a fetch TypeError to offline when the connection dropped during the request', async () => {
    const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    const fetchImpl: typeof fetch = async () => {
      onLine.mockReturnValue(false);
      throw new TypeError('Failed to fetch');
    };
    const error = await rejection(createTomTomProvider({ fetchImpl }).route(routeRequest));
    expect(error.kind).toBe('offline');
  });

  it('reports offline without a request when the browser says it is offline', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const { fetchImpl, urls } = fakeFetch(() => json(routeSuccess));
    const error = await rejection(createTomTomProvider({ fetchImpl }).route(routeRequest));
    expect(error.kind).toBe('offline');
    expect(urls).toEqual([]);
  });

  it('maps an abort to aborted', async () => {
    const fetchImpl: typeof fetch = (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(new DOMException('The operation was aborted.', 'AbortError')),
        );
      });
    const controller = new AbortController();
    const pending = createTomTomProvider({ fetchImpl }).route({
      ...routeRequest,
      signal: controller.signal,
    });
    controller.abort();
    expect((await rejection(pending)).kind).toBe('aborted');
  });
});

describe('createTomTomProvider().suggest', () => {
  it('keeps the places TomTom can detail and drops category shortcuts and unknown kinds', async () => {
    const { fetchImpl } = fakeFetch(() => json(suggestSuccess));
    const suggestions = await createTomTomProvider({ fetchImpl }).suggest({
      query: 'part dieu',
      lang: 'fr',
    });
    expect(suggestions).toEqual([
      {
        id: 'tomtom:g6JpZK8yNTAwMDkwMDAzNzM1NjahY6NGUkGhdqdVbmlmaWVk',
        label: 'Gare de Lyon Part-Dieu',
        address: 'Place Charles Béraudier, 69003 Lyon, France',
        ref: { type: 'pois', id: 'g6JpZK8yNTAwMDkwMDAzNzM1NjahY6NGUkGhdqdVbmlmaWVk' },
      },
      {
        id: 'tomtom:ZZ1aAAvMDGwzNTE4ODU2NjE',
        label: '17 Rue du Docteur Bouchut',
        address: '69003 Lyon',
        ref: { type: 'addresses', id: 'ZZ1aAAvMDGwzNTE4ODU2NjE' },
      },
      {
        id: 'tomtom:XY1bBBwNDA5ODQ5',
        label: 'Villeurbanne',
        address: 'Villeurbanne',
        ref: { type: 'areas', id: 'XY1bBBwNDA5ODQ5' },
      },
    ]);
  });

  it('returns an empty list for no results', async () => {
    const { fetchImpl } = fakeFetch(() => json(suggestEmpty));
    await expect(
      createTomTomProvider({ fetchImpl }).suggest({ query: 'zzqxq', lang: 'en' }),
    ).resolves.toEqual([]);
  });

  it('builds a suggest URL with the query, language, location bias and session', async () => {
    const { fetchImpl, urls } = fakeFetch(() => json(suggestEmpty));
    await createTomTomProvider({ fetchImpl }).suggest({
      query: ' Rue de la Paix / 12 ',
      lang: 'en',
      near: { lat: 45.76, lon: 4.83 },
      session: '3f1c2d4e-5a6b-4c7d-8e9f-0a1b2c3d4e5f',
    });
    const url = new URL(urls[0]!);
    expect(url.origin).toBe(location.origin);
    expect(url.pathname).toBe('/api/places/suggest');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      q: 'Rue de la Paix / 12',
      lang: 'en-GB',
      lat: '45.760000',
      lon: '4.830000',
      session: '3f1c2d4e-5a6b-4c7d-8e9f-0a1b2c3d4e5f',
    });
  });

  it('uses fr-FR and sends no bias or session when none is given', async () => {
    const { fetchImpl, urls } = fakeFetch(() => json(suggestEmpty));
    await createTomTomProvider({ fetchImpl }).suggest({ query: 'lyon', lang: 'fr' });
    const params = new URL(urls[0]!).searchParams;
    expect(params.get('lang')).toBe('fr-FR');
    expect(params.has('lat')).toBe(false);
    expect(params.has('session')).toBe(false);
  });

  it('skips the request for a blank query', async () => {
    const { fetchImpl, urls } = fakeFetch(() => json(suggestEmpty));
    await expect(
      createTomTomProvider({ fetchImpl }).suggest({ query: '  ', lang: 'en' }),
    ).resolves.toEqual([]);
    expect(urls).toEqual([]);
  });

  it('rejects a response without a results list with unknown', async () => {
    const { fetchImpl } = fakeFetch(() => json(suggestMalformed));
    const error = await rejection(
      createTomTomProvider({ fetchImpl }).suggest({ query: 'lyon', lang: 'en' }),
    );
    expect(error.kind).toBe('unknown');
  });

  it('maps 401 to unavailable without leaking the key', async () => {
    const { fetchImpl } = fakeFetch(() => json(error401, 401));
    const error = await rejection(
      createTomTomProvider({ fetchImpl }).suggest({ query: 'lyon', lang: 'en' }),
    );
    expect(error.kind).toBe('unavailable');
  });

  it('maps a 403 that is not a quota message to unavailable, as when the key lacks the product', async () => {
    const { fetchImpl } = fakeFetch(() =>
      json({ detailedError: { code: 'FORBIDDEN', message: 'Not entitled to use this API' } }, 403),
    );
    const error = await rejection(
      createTomTomProvider({ fetchImpl }).suggest({ query: 'lyon', lang: 'en' }),
    );
    expect(error.kind).toBe('unavailable');
  });

  it('maps a 429 to rate-limited', async () => {
    const { fetchImpl } = fakeFetch(() => json({}, 429));
    const error = await rejection(
      createTomTomProvider({ fetchImpl }).suggest({ query: 'lyon', lang: 'en' }),
    );
    expect(error.kind).toBe('rate-limited');
  });
});

describe('createTomTomProvider().details', () => {
  const suggestion = {
    id: 'tomtom:g6Jp',
    label: 'Gare de Lyon Part-Dieu',
    address: 'Place Charles Béraudier, 69003 Lyon, France',
    ref: { type: 'pois', id: 'g6Jp' },
  };

  it('turns the details into a place, reading GeoJSON as [longitude, latitude]', async () => {
    const { fetchImpl } = fakeFetch(() => json(detailsSuccess));
    const place = await createTomTomProvider({ fetchImpl }).details({ suggestion, lang: 'fr' });
    expect(place).toEqual({
      id: 'tomtom:g6JpZK8yNTAwMDkwMDAzNzM1NjahY6NGUkGhdqdVbmlmaWVk',
      label: 'Gare de Lyon Part-Dieu',
      address: 'Place Charles Béraudier, 69003 Lyon',
      position: { lat: 45.76058, lon: 4.85954 },
    });
  });

  it('builds the details URL from the suggestion, with language and session', async () => {
    const { fetchImpl, urls } = fakeFetch(() => json(detailsSuccess));
    await createTomTomProvider({ fetchImpl }).details({
      suggestion,
      lang: 'en',
      session: '3f1c2d4e-5a6b-4c7d-8e9f-0a1b2c3d4e5f',
    });
    const url = new URL(urls[0]!);
    expect(url.origin).toBe(location.origin);
    expect(url.pathname).toBe('/api/places/details/pois/g6Jp');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      lang: 'en-GB',
      session: '3f1c2d4e-5a6b-4c7d-8e9f-0a1b2c3d4e5f',
    });
  });

  it('rejects details without a usable position with unknown', async () => {
    const { fetchImpl } = fakeFetch(() => json(detailsMalformed));
    const error = await rejection(
      createTomTomProvider({ fetchImpl }).details({ suggestion, lang: 'en' }),
    );
    expect(error.kind).toBe('unknown');
  });

  it('maps a network failure to network', async () => {
    const fetchImpl: typeof fetch = () => Promise.reject(new TypeError('Failed to fetch'));
    const error = await rejection(
      createTomTomProvider({ fetchImpl }).details({ suggestion, lang: 'en' }),
    );
    expect(error.kind).toBe('network');
  });
});
