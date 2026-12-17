import type {
  LatLng,
  Lang,
  Place,
  PlaceSuggestion,
  ProviderErrorKind,
  RouteEstimate,
} from '../domain/types';

/**
 * Errors that will fail every remaining slot the same way; retrying them only burns quota.
 * `rate-limited` is fatal only once its backoff retries are exhausted.
 */
export const FATAL_KINDS: ReadonlySet<ProviderErrorKind> = new Set([
  'unavailable',
  'forbidden',
  'rate-limited',
]);

export class ProviderError extends Error {
  readonly kind: ProviderErrorKind;

  constructor(kind: ProviderErrorKind, message?: string) {
    super(message ?? kind);
    this.name = 'ProviderError';
    this.kind = kind;
  }
}

export interface SuggestRequest {
  query: string;
  lang: Lang;
  /** Bias results toward this point (usually the user's location or origin). */
  near?: LatLng;
  /** One id per typing session, from the first keystroke to the pick; TomTom uses it to relate the calls. */
  session?: string;
  signal?: AbortSignal;
}

export interface DetailsRequest {
  suggestion: PlaceSuggestion;
  lang: Lang;
  session?: string;
  signal?: AbortSignal;
}

export interface RouteRequest {
  from: LatLng;
  to: LatLng;
  departAt: Date;
  signal?: AbortSignal;
}

/** The seam between the app and a routing vendor. TomTom is the only implementation in v1. */
export interface TrafficProvider {
  /** Place autocomplete, without positions. Rejects with ProviderError. */
  suggest(request: SuggestRequest): Promise<PlaceSuggestion[]>;
  /** The chosen suggestion as a place with coordinates. Rejects with ProviderError. */
  details(request: DetailsRequest): Promise<Place>;
  /** One departure time -> one estimate. Rejects with ProviderError. */
  route(request: RouteRequest): Promise<RouteEstimate>;
}
