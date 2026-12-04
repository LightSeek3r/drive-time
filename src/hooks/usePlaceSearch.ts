import { useCallback, useEffect, useRef, useState } from 'react';
import type { Lang, LatLng, Place, PlaceSuggestion, ProviderErrorKind } from '../domain/types';
import { ProviderError } from '../providers/trafficProvider';
import { useStablePoint } from './useStablePoint';
import { useTrafficProvider } from './useTrafficProvider';

const DEBOUNCE_MS = 300;
const MIN_QUERY_LENGTH = 3;

export type PlaceSearchStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface PlaceSearchInput {
  query: string;
  lang: Lang;
  near?: LatLng;
}

export interface PlaceSearchResult {
  suggestions: PlaceSuggestion[];
  status: PlaceSearchStatus;
  error: ProviderErrorKind | null;
}

interface SearchState {
  /** The request `result` answers; a mismatch with the current request means a newer one is pending. */
  requestKey: string;
  result: PlaceSearchResult;
}

const NO_SUGGESTIONS: PlaceSuggestion[] = [];
const IDLE_RESULT: PlaceSearchResult = { suggestions: NO_SUGGESTIONS, status: 'idle', error: null };
function ready(suggestions: PlaceSuggestion[]): PlaceSearchResult {
  return { suggestions, status: 'ready', error: null };
}

const IDLE_STATE: SearchState = { requestKey: '', result: IDLE_RESULT };

export interface PlaceSearch extends PlaceSearchResult {
  /** Fetches the position of a chosen suggestion and ends the typing session. Rejects with ProviderError. */
  resolve: (suggestion: PlaceSuggestion) => Promise<Place>;
}

function newSessionId(): string | undefined {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : undefined;
}

export function usePlaceSearch({ query, lang, near }: PlaceSearchInput): PlaceSearch {
  const provider = useTrafficProvider();
  const nearPoint = useStablePoint(near);
  const trimmed = query.trim();
  const searchable = trimmed.length >= MIN_QUERY_LENGTH;
  const requestKey = `${lang}|${nearPoint ? `${nearPoint.lat},${nearPoint.lon}` : '-'}|${trimmed}`;

  const [state, setState] = useState<SearchState>(IDLE_STATE);
  // One id from the first keystroke to the pick, so TomTom sees the suggest calls and the details call as one flow.
  const sessionRef = useRef<string | undefined>(undefined);
  const lastSuccess = useRef<{ requestKey: string; suggestions: PlaceSuggestion[] } | null>(null);

  useEffect(() => {
    if (!searchable) {
      // Drops stale suggestions so a retyped query does not briefly show the old list.
      setState(IDLE_STATE);
      sessionRef.current = undefined;
      return;
    }
    const cached = lastSuccess.current;
    if (cached?.requestKey === requestKey) {
      setState({ requestKey, result: ready(cached.suggestions) });
      return;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => {
      sessionRef.current ??= newSessionId();
      provider
        .suggest({
          query: trimmed,
          lang,
          near: nearPoint ?? undefined,
          session: sessionRef.current,
          signal: controller.signal,
        })
        .then(
          (suggestions) => {
            if (controller.signal.aborted) return;
            lastSuccess.current = { requestKey, suggestions };
            setState({ requestKey, result: ready(suggestions) });
          },
          (failure: unknown) => {
            if (controller.signal.aborted) return;
            const kind = failure instanceof ProviderError ? failure.kind : 'unknown';
            if (kind === 'aborted') return;
            setState({
              requestKey,
              result: { suggestions: NO_SUGGESTIONS, status: 'error', error: kind },
            });
          },
        );
    }, DEBOUNCE_MS);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [searchable, requestKey, provider, trimmed, lang, nearPoint]);

  const resolve = useCallback(
    async (suggestion: PlaceSuggestion) => {
      const session = sessionRef.current;
      sessionRef.current = undefined;
      return provider.details({ suggestion, lang, session });
    },
    [provider, lang],
  );

  if (!searchable) return { ...IDLE_RESULT, resolve };
  if (state.requestKey !== requestKey) {
    // Keep the previous list on screen while the next one is debounced or in flight.
    return { suggestions: state.result.suggestions, status: 'loading', error: null, resolve };
  }
  return { ...state.result, resolve };
}
