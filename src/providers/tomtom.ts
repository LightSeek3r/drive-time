import { toRfc3339 } from '../domain/departures';
import type { Lang, LatLng, Place, PlaceSuggestion, RouteEstimate } from '../domain/types';
import {
  ProviderError,
  type DetailsRequest,
  type RouteRequest,
  type SuggestRequest,
  type TrafficProvider,
} from './trafficProvider';

// Same-origin proxy (worker/) that adds the TomTom key; the browser never holds it.
const ROUTING_URL = '/api/routing/1/calculateRoute/';
const SUGGEST_URL = '/api/places/suggest';
const DETAILS_URL = '/api/places/details/';

// Orbis result kind -> the path segment its details endpoint expects. `discoverAction` ("Restaurant") is
// a category shortcut with no place behind it, so it has no entry and is dropped.
const DETAILS_SEGMENT: Readonly<Record<string, string>> = {
  poi: 'pois',
  address: 'addresses',
  street: 'streets',
  intersection: 'intersections',
  area: 'areas',
};
// Same shape the Worker accepts; anything else could not be fetched back.
const RESULT_ID = /^[A-Za-z0-9_-]{1,64}$/;

const SEARCH_LANGUAGE: Record<Lang, string> = { en: 'en-GB', fr: 'fr-FR' };

// MAP_MATCHING_FAILURE = a point is not near a drivable road; to the user that is also "no route".
const NO_ROUTE_CODES = /NO_ROUTE_FOUND|MAP_MATCHING_FAILURE/;
// Search docs list "Rate or volume limit exceeded" as a 403 cause; it must not read as a bad key.
const QUOTA_403 = /limit|qps|quota/i;

export interface TomTomOptions {
  fetchImpl?: typeof fetch;
}

export function createTomTomProvider({ fetchImpl }: TomTomOptions = {}): TrafficProvider {
  // A plain call, never `opts.fetchImpl(...)`: browsers throw "Illegal invocation" when fetch's `this` is not window.
  const doFetch: typeof fetch = fetchImpl ?? ((input, init) => fetch(input, init));

  async function getJson(url: URL, signal: AbortSignal | undefined): Promise<unknown> {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      throw new ProviderError('offline', 'Device is offline');
    }
    try {
      const response = await doFetch(url.toString(), { signal });
      if (!response.ok) throw await httpError(response);
      return await response.json();
    } catch (error) {
      throw toProviderError(error, signal);
    }
  }

  return {
    async route({ from, to, departAt, signal }: RouteRequest): Promise<RouteEstimate> {
      const url = new URL(
        `${ROUTING_URL}${formatPoint(from)}:${formatPoint(to)}/json`,
        location.origin,
      );
      url.searchParams.set('departAt', toRfc3339(departAt));
      url.searchParams.set('traffic', 'true');
      url.searchParams.set('computeTravelTimeFor', 'all');
      url.searchParams.set('routeType', 'fastest');
      url.searchParams.set('travelMode', 'car');
      return parseRoute(await getJson(url, signal));
    },

    async suggest({
      query,
      lang,
      near,
      session,
      signal,
    }: SuggestRequest): Promise<PlaceSuggestion[]> {
      const trimmed = query.trim();
      if (trimmed === '') return [];
      const url = new URL(SUGGEST_URL, location.origin);
      url.searchParams.set('q', trimmed);
      url.searchParams.set('lang', SEARCH_LANGUAGE[lang]);
      if (near) {
        url.searchParams.set('lat', near.lat.toFixed(6));
        url.searchParams.set('lon', near.lon.toFixed(6));
      }
      if (session !== undefined) url.searchParams.set('session', session);
      return parseSuggestions(await getJson(url, signal));
    },

    async details({ suggestion, lang, session, signal }: DetailsRequest): Promise<Place> {
      const { type, id } = suggestion.ref;
      const url = new URL(`${DETAILS_URL}${type}/${id}`, location.origin);
      url.searchParams.set('lang', SEARCH_LANGUAGE[lang]);
      if (session !== undefined) url.searchParams.set('session', session);
      return parseDetails(await getJson(url, signal));
    },
  };
}

function formatPoint({ lat, lon }: LatLng): string {
  // toFixed avoids exponent notation (String(1e-7) === "1e-7") in the URL path.
  return `${lat.toFixed(6)},${lon.toFixed(6)}`;
}

async function httpError(response: Response): Promise<ProviderError> {
  const { status } = response;
  if (status === 429) return new ProviderError('rate-limited', 'TomTom HTTP 429');
  // 401/403 means TomTom rejected the proxy's key and 503 means the proxy has none: neither is fixable by the user.
  if (status === 401 || status === 403) {
    const body = await response.text();
    if (status === 403 && proxyErrorCode(body) === 'forbidden') {
      return new ProviderError('forbidden', 'Proxy HTTP 403 (not same-origin)');
    }
    return status === 403 && QUOTA_403.test(body)
      ? new ProviderError('rate-limited', 'TomTom HTTP 403 (quota)')
      : new ProviderError('unavailable', `TomTom HTTP ${status}`);
  }
  if (status === 503) return new ProviderError('unavailable', 'Proxy HTTP 503');
  if (status >= 500) return new ProviderError('server', `HTTP ${status}`);
  if (status === 400 || status === 404) {
    const code = detailedErrorText(await response.text());
    if (code !== undefined && NO_ROUTE_CODES.test(code)) {
      return new ProviderError('no-route', `TomTom HTTP ${status}: ${code}`);
    }
    return new ProviderError('unknown', `TomTom HTTP ${status}${code ? `: ${code}` : ''}`);
  }
  return new ProviderError('unknown', `TomTom HTTP ${status}`);
}

/** The Worker's own refusals carry `{"error": "<code>"}`; TomTom's bodies never have that shape. */
function proxyErrorCode(body: string): string | undefined {
  try {
    const json: unknown = JSON.parse(body);
    return isRecord(json) && typeof json.error === 'string' ? json.error : undefined;
  } catch {
    return undefined;
  }
}

/** `code` plus `message` of a TomTom JSON error body; docs say to match substrings of either. */
function detailedErrorText(body: string): string | undefined {
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return undefined; // not JSON (e.g. the XML gateway errors): nothing to match, caller maps to 'unknown'
  }
  const detail = isRecord(json) ? json.detailedError : undefined;
  if (!isRecord(detail)) return undefined;
  const parts = [detail.code, detail.message].filter((p): p is string => typeof p === 'string');
  return parts.length > 0 ? parts.join(' ') : undefined;
}

function toProviderError(error: unknown, signal: AbortSignal | undefined): ProviderError {
  if (error instanceof ProviderError) return error;
  const name = errorName(error);
  if (signal?.aborted || name === 'AbortError') return new ProviderError('aborted');
  // fetch rejects with TypeError on network failure. The device can be online while the service is not
  // reachable (DNS, blocked host, dropped connection), which is not the user's connection to check.
  if (name === 'TypeError') {
    const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
    return new ProviderError(offline ? 'offline' : 'network', 'Network request failed');
  }
  if (name === 'SyntaxError') return new ProviderError('unknown', 'TomTom returned invalid JSON');
  return new ProviderError('unknown', name ? `Unexpected ${name}` : 'Unexpected error');
}

function errorName(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('name' in error)) return undefined;
  return typeof error.name === 'string' ? error.name : undefined;
}

function malformed(what: string): ProviderError {
  return new ProviderError('unknown', `Malformed TomTom ${what} response`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonNegativeNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function isLatLng(value: unknown): value is LatLng {
  return (
    isRecord(value) &&
    typeof value.lat === 'number' &&
    typeof value.lon === 'number' &&
    Math.abs(value.lat) <= 90 &&
    Math.abs(value.lon) <= 180
  );
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

function parseRoute(json: unknown): RouteEstimate {
  const routes = isRecord(json) ? json.routes : undefined;
  if (!Array.isArray(routes)) throw malformed('routing');
  const route: unknown = routes[0];
  if (route === undefined) throw new ProviderError('no-route', 'TomTom returned no routes');
  const summary = isRecord(route) ? route.summary : undefined;
  if (!isRecord(summary)) throw malformed('routing');

  const {
    travelTimeInSeconds,
    noTrafficTravelTimeInSeconds,
    lengthInMeters,
    historicTrafficTravelTimeInSeconds,
    liveTrafficIncidentsTravelTimeInSeconds,
  } = summary;
  if (!isNonNegativeNumber(travelTimeInSeconds) || !isNonNegativeNumber(lengthInMeters)) {
    throw malformed('routing');
  }
  if (
    noTrafficTravelTimeInSeconds !== undefined &&
    !isNonNegativeNumber(noTrafficTravelTimeInSeconds)
  ) {
    throw malformed('routing');
  }
  return {
    durationSec: travelTimeInSeconds,
    freeFlowSec: noTrafficTravelTimeInSeconds ?? travelTimeInSeconds,
    distanceM: lengthInMeters,
    // Optional extras: a bad value is dropped rather than failing the whole route.
    ...(isNonNegativeNumber(historicTrafficTravelTimeInSeconds) && {
      historicSec: historicTrafficTravelTimeInSeconds,
    }),
    ...(isNonNegativeNumber(liveTrafficIncidentsTravelTimeInSeconds) && {
      liveSec: liveTrafficIncidentsTravelTimeInSeconds,
    }),
  };
}

function parseSuggestions(json: unknown): PlaceSuggestion[] {
  const results = isRecord(json) ? json.results : undefined;
  if (!Array.isArray(results)) throw malformed('search');
  // A result that cannot be fetched back is skipped rather than failing the whole list.
  return results.flatMap((result: unknown) => {
    const suggestion = parseSuggestion(result);
    return suggestion === undefined ? [] : [suggestion];
  });
}

function parseSuggestion(result: unknown): PlaceSuggestion | undefined {
  if (!isRecord(result) || typeof result.type !== 'string') return undefined;
  const segment = DETAILS_SEGMENT[result.type];
  const id = optionalString(result.id);
  const label = optionalString(result.title);
  if (segment === undefined || id === undefined || label === undefined || !RESULT_ID.test(id)) {
    return undefined;
  }
  return {
    id: `tomtom:${id}`,
    label,
    address: addressLine(result, label),
    ref: { type: segment, id },
  };
}

function parseDetails(json: unknown): Place {
  if (!isRecord(json)) throw malformed('details');
  const id = optionalString(json.id);
  const label = optionalString(json.title);
  const position = parsePosition(json.position);
  if (id === undefined || label === undefined || position === undefined) throw malformed('details');
  return { id: `tomtom:${id}`, label, address: addressLine(json, label), position };
}

/** The subtitles are TomTom's own localised address lines; the title stands in when there are none. */
function addressLine(result: Record<string, unknown>, title: string): string {
  const lines = Array.isArray(result.subtitles)
    ? result.subtitles.flatMap((line: unknown) => optionalString(line) ?? [])
    : [];
  return lines.length > 0 ? lines.join(', ') : title;
}

/** GeoJSON order is [longitude, latitude]. */
function parsePosition(value: unknown): LatLng | undefined {
  if (!isRecord(value) || !Array.isArray(value.coordinates)) return undefined;
  const [lon, lat] = value.coordinates as unknown[];
  const position = { lat, lon };
  return isLatLng(position) ? position : undefined;
}
