import { act, renderHook } from '@testing-library/react';
import type { Lang, Place, PlaceSuggestion } from '../domain/types';
import {
  ProviderError,
  type DetailsRequest,
  type SuggestRequest,
  type TrafficProvider,
} from '../providers/trafficProvider';
import { usePlaceSearch } from './usePlaceSearch';

const suggest = vi.fn<(request: SuggestRequest) => Promise<PlaceSuggestion[]>>();
const details = vi.fn<(request: DetailsRequest) => Promise<Place>>();
const provider: TrafficProvider = {
  suggest,
  details,
  route: () => Promise.reject(new Error('unused')),
};

vi.mock('./useTrafficProvider', () => ({ useTrafficProvider: () => provider }));

const lyon: PlaceSuggestion = {
  id: '1',
  label: 'Lyon',
  address: 'Lyon, France',
  ref: { type: 'areas', id: 'lyon' },
};
const lyonPlace: Place = { ...lyon, position: { lat: 45.76, lon: 4.83 } };

interface Props {
  query: string;
  lang?: Lang;
}

function render(initial: Props) {
  return renderHook(({ query, lang = 'en' }: Props) => usePlaceSearch({ query, lang }), {
    initialProps: initial,
  });
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  suggest.mockReset();
  suggest.mockResolvedValue([lyon]);
  details.mockReset();
  details.mockResolvedValue(lyonPlace);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('usePlaceSearch', () => {
  it('does nothing below three trimmed characters', async () => {
    const { result } = render({ query: '  ly ' });

    await advance(1000);

    expect(suggest).not.toHaveBeenCalled();
    expect(result.current).toMatchObject({ suggestions: [], status: 'idle', error: null });
  });

  it('debounces 300 ms, then returns the suggestions', async () => {
    const { result } = render({ query: ' lyon ' });
    expect(result.current.status).toBe('loading');

    await advance(299);
    expect(suggest).not.toHaveBeenCalled();

    await advance(1);
    expect(suggest).toHaveBeenCalledTimes(1);
    expect(suggest.mock.calls[0]?.[0]).toMatchObject({ query: 'lyon', lang: 'en' });
    expect(result.current).toMatchObject({ suggestions: [lyon], status: 'ready', error: null });
  });

  it('sends only the last query of a typing burst', async () => {
    const { rerender } = render({ query: 'lyo' });
    await advance(200);
    rerender({ query: 'lyon' });
    await advance(200);
    rerender({ query: 'lyon p' });
    await advance(300);

    expect(suggest).toHaveBeenCalledTimes(1);
    expect(suggest.mock.calls[0]?.[0].query).toBe('lyon p');
  });

  it('aborts the in-flight request and ignores its late result when the query changes', async () => {
    let resolveFirst: (places: PlaceSuggestion[]) => void = () => undefined;
    suggest.mockImplementationOnce(
      () => new Promise<PlaceSuggestion[]>((resolve) => (resolveFirst = resolve)),
    );
    const other: PlaceSuggestion = { ...lyon, id: '2', label: 'Paris' };
    const { result, rerender } = render({ query: 'lyon' });
    await advance(300);
    const firstSignal = suggest.mock.calls[0]?.[0].signal;

    suggest.mockResolvedValueOnce([other]);
    rerender({ query: 'paris' });
    expect(firstSignal?.aborted).toBe(true);
    await advance(300);
    await act(async () => resolveFirst([lyon]));

    expect(result.current.suggestions).toEqual([other]);
  });

  it('keeps the previous suggestions visible while the next query loads', async () => {
    const { result, rerender } = render({ query: 'lyon' });
    await advance(300);

    rerender({ query: 'lyons' });

    expect(result.current).toMatchObject({ suggestions: [lyon], status: 'loading' });
  });

  it('surfaces provider errors', async () => {
    suggest.mockRejectedValue(new ProviderError('unavailable'));
    const { result } = render({ query: 'lyon' });

    await advance(300);

    expect(result.current).toMatchObject({
      suggestions: [],
      status: 'error',
      error: 'unavailable',
    });
  });

  it('maps non-provider failures to unknown', async () => {
    suggest.mockRejectedValue(new TypeError('boom'));
    const { result } = render({ query: 'lyon' });

    await advance(300);

    expect(result.current.error).toBe('unknown');
  });

  it('does not surface an aborted rejection as an error', async () => {
    suggest.mockRejectedValue(new ProviderError('aborted'));
    const { result } = render({ query: 'lyon' });

    await advance(300);

    expect(result.current.error).toBeNull();
    expect(result.current.status).toBe('loading');
  });

  it('clears results when the query is cleared', async () => {
    const { result, rerender } = render({ query: 'lyon' });
    await advance(300);
    expect(result.current.suggestions).toEqual([lyon]);

    rerender({ query: '' });

    expect(result.current).toMatchObject({ suggestions: [], status: 'idle', error: null });
  });

  it('answers an identical repeat query from the cache', async () => {
    const { result, rerender } = render({ query: 'lyon' });
    await advance(300);
    rerender({ query: 'ly' });
    await advance(300);

    rerender({ query: 'lyon' });

    expect(result.current).toMatchObject({ suggestions: [lyon], status: 'ready' });
    await advance(1000);
    expect(suggest).toHaveBeenCalledTimes(1);
  });

  it('does not reuse the cache across languages', async () => {
    const { rerender } = render({ query: 'lyon', lang: 'en' });
    await advance(300);

    rerender({ query: 'lyon', lang: 'fr' });
    await advance(300);

    expect(suggest).toHaveBeenCalledTimes(2);
  });

  it('aborts on unmount', async () => {
    const { unmount } = render({ query: 'lyon' });
    await advance(300);

    unmount();

    expect(suggest.mock.calls[0]?.[0].signal?.aborted).toBe(true);
  });

  describe('picking', () => {
    it('resolves a suggestion to a place with the language and the typing session', async () => {
      const { result } = render({ query: 'lyon', lang: 'fr' });
      await advance(300);

      const place = await act(() => result.current.resolve(lyon));

      expect(place).toEqual(lyonPlace);
      const session = suggest.mock.calls[0]?.[0].session;
      expect(session).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
      expect(details.mock.calls[0]?.[0]).toMatchObject({ suggestion: lyon, lang: 'fr', session });
    });

    it('keeps one session across keystrokes and starts a new one after a pick', async () => {
      const { result, rerender } = render({ query: 'lyo' });
      await advance(300);
      rerender({ query: 'lyon' });
      await advance(300);
      const first = suggest.mock.calls[0]?.[0].session;
      expect(suggest.mock.calls[1]?.[0].session).toBe(first);

      await act(() => result.current.resolve(lyon));
      rerender({ query: 'lyon part' });
      await advance(300);

      const next = suggest.mock.calls[2]?.[0].session;
      expect(next).toBeDefined();
      expect(next).not.toBe(first);
    });

    it('starts a new session once the query is cleared', async () => {
      const { rerender } = render({ query: 'lyon' });
      await advance(300);
      rerender({ query: '' });
      rerender({ query: 'paris' });
      await advance(300);

      expect(suggest.mock.calls[1]?.[0].session).not.toBe(suggest.mock.calls[0]?.[0].session);
    });

    it('passes a failed lookup on as the provider error', async () => {
      details.mockRejectedValue(new ProviderError('offline'));
      const { result } = render({ query: 'lyon' });
      await advance(300);

      await expect(act(() => result.current.resolve(lyon))).rejects.toMatchObject({
        kind: 'offline',
      });
    });
  });
});
