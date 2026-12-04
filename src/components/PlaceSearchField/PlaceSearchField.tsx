import { useState, type ComponentProps } from 'react';
import type { Lang, LatLng, Place, PlaceSuggestion, ProviderErrorKind } from '../../domain/types';
import { usePlaceSearch } from '../../hooks/usePlaceSearch';
import { ProviderError } from '../../providers/trafficProvider';
import { useT } from '../../i18n';
import { ERROR_COPY } from '../ErrorBanner/copy';
import { PlaceField } from '../PlaceField/PlaceField';

type PassThrough = Pick<
  ComponentProps<typeof PlaceField>,
  | 'label'
  | 'value'
  | 'tag'
  | 'onFocus'
  | 'trailing'
  | 'shape'
  | 'marker'
  | 'shortcuts'
  | 'placeholder'
>;

interface PlaceSearchFieldProps extends PassThrough {
  lang: Lang;
  near?: LatLng;
  onSelect: (place: Place) => void;
}

/** Wires a PlaceField to the place search hook; the field itself stays presentational. */
export function PlaceSearchField({ lang, near, onSelect, ...field }: PlaceSearchFieldProps) {
  const t = useT();
  const [query, setQuery] = useState('');
  const [pickError, setPickError] = useState<ProviderErrorKind | null>(null);
  const { suggestions, status, error, resolve } = usePlaceSearch({ query, lang, near });
  const shownError = pickError ?? error;
  const errorMessage =
    shownError === null || shownError === 'aborted' ? undefined : t(ERROR_COPY[shownError].text);

  const select = async (suggestion: PlaceSuggestion) => {
    setPickError(null);
    try {
      onSelect(await resolve(suggestion));
    } catch (failure) {
      setPickError(failure instanceof ProviderError ? failure.kind : 'unknown');
      throw failure;
    }
  };

  return (
    <PlaceField
      {...field}
      // A failed pick replaces the list with its message, so the field is not left looking idle.
      suggestions={pickError === null ? suggestions : []}
      status={pickError === null ? status : 'error'}
      errorMessage={errorMessage}
      onQueryChange={(next) => {
        setPickError(null);
        setQuery(next);
      }}
      onSelect={select}
    />
  );
}
