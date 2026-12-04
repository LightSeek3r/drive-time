import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { Place, PlaceSuggestion } from '../../domain/types';
import { useT } from '../../i18n';
import { Icon, type IconName } from '../Icon/Icon';
import styles from './PlaceField.module.css';

export type SearchStatus = 'idle' | 'loading' | 'ready' | 'error';

/** A fixed entry offered before the user types (a saved place, or the prompt to set one up). */
export interface PlaceShortcut {
  id: string;
  label: string;
  address?: string;
  icon: IconName;
  /** An unset place: drawn as an invitation, not a destination. */
  setup?: boolean;
  onChoose: () => void;
  /** A saved place can be replaced from the same list: a button on its row, and ArrowRight from the keyboard. */
  edit?: { label: string; run: () => void };
}

interface PlaceFieldProps {
  label: string;
  value: Place | null;
  /** A saved-place name ("Home") shown in bold ahead of the address. */
  tag?: string;
  suggestions: readonly PlaceSuggestion[];
  /** Offered while the field is focused and empty of typing, so Home and Work are one pick away. */
  shortcuts?: readonly PlaceShortcut[];
  status: SearchStatus;
  /** Shown in place of the list when the search failed. */
  errorMessage?: string;
  onQueryChange: (query: string) => void;
  /** Resolves once the pick is final; the field stays open until then, and when it rejects the parent says why. */
  onSelect: (suggestion: PlaceSuggestion) => void | Promise<void>;
  onFocus?: () => void;
  /** Controls that live inside the field, after the text (e.g. "use my location"). */
  trailing?: ReactNode;
  /** Where the field sits in the From/To stack, so the pair shares one hairline. */
  shape?: 'solo' | 'top' | 'bottom';
  /** The glyph on the route rail; omit for a field outside the From/To stack. */
  marker?: 'from' | 'to';
  /** Overrides the default search hint while the field is empty (e.g. a labelled sample route). */
  placeholder?: string;
}

interface Option {
  id: string;
  label: string;
  address: string;
  icon: IconName | null;
  setup: boolean;
  choose: () => void;
  edit: { label: string; run: () => void } | null;
}

function addressOf(place: Place): string {
  return place.address === '' ? place.label : place.address;
}

function plainText(place: Place | null, tag: string | undefined): string {
  if (place === null) return '';
  const detail = place.address === '' ? '' : addressOf(place);
  if (tag === undefined) return place.address === '' ? place.label : `${place.label}, ${detail}`;
  return detail === '' ? tag : `${tag} — ${detail}`;
}

/** Search combobox: ARIA 1.2 pattern with a listbox popup and a roving active descendant. */
export function PlaceField({
  label,
  value,
  tag,
  suggestions,
  shortcuts = [],
  status,
  errorMessage,
  onQueryChange,
  onSelect,
  onFocus,
  trailing,
  shape = 'solo',
  marker,
  placeholder,
}: PlaceFieldProps) {
  const t = useT();
  const baseId = useId();
  const inputId = `${baseId}-input`;
  const listId = `${baseId}-list`;
  const optionId = (index: number) => `${baseId}-option-${index}`;
  const inputRef = useRef<HTMLInputElement>(null);

  const [focused, setFocused] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [picking, setPicking] = useState(false);
  const pickingRef = useRef(false);

  const typing = draft !== null && draft.trim() !== '';
  const showShortcuts = focused && !dismissed && !typing && shortcuts.length > 0;
  const showsMessage = status === 'loading' || status === 'error' || status === 'ready';
  const showResults = focused && searching && typing && (suggestions.length > 0 || showsMessage);
  const open = showShortcuts || showResults;
  const text = draft ?? plainText(value, tag);

  const reset = () => {
    // Blurring closes the keyboard on phones and keeps the shortcut list from reopening on the same focus.
    inputRef.current?.blur();
    setDraft(null);
    setSearching(false);
    setActiveIndex(-1);
    onQueryChange('');
  };

  const pick = async (suggestion: PlaceSuggestion) => {
    // A second tap while the position is still being fetched would start a second details call.
    if (pickingRef.current) return;
    pickingRef.current = true;
    setPicking(true);
    try {
      await onSelect(suggestion);
      reset();
    } catch {
      // Left open on purpose: the parent turns the failure into the message shown in this list.
    } finally {
      pickingRef.current = false;
      setPicking(false);
    }
  };

  const options: readonly Option[] = showShortcuts
    ? shortcuts.map((shortcut) => ({
        id: shortcut.id,
        label: shortcut.label,
        address: shortcut.address ?? '',
        icon: shortcut.icon,
        setup: shortcut.setup === true,
        choose: () => {
          reset();
          shortcut.onChoose();
        },
        edit: shortcut.edit
          ? {
              label: shortcut.edit.label,
              run: () => {
                reset();
                shortcut.edit?.run();
              },
            }
          : null,
      }))
    : suggestions.map((suggestion) => ({
        id: suggestion.id,
        label: suggestion.label,
        address: suggestion.address,
        icon: null,
        setup: false,
        choose: () => void pick(suggestion),
        edit: null,
      }));
  const hasOptions = options.length > 0;

  const move = (step: 1 | -1) => {
    if (!hasOptions) return;
    setDismissed(false);
    setActiveIndex((current) => (current + step + options.length) % options.length);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        move(1);
        break;
      case 'ArrowUp':
        event.preventDefault();
        move(-1);
        break;
      case 'Enter': {
        const chosen = options[activeIndex] ?? (showResults ? options[0] : undefined);
        if (open && chosen !== undefined) {
          event.preventDefault();
          chosen.choose();
        }
        break;
      }
      case 'ArrowRight': {
        // Only on a highlighted shortcut that has one; elsewhere the arrow keeps moving the caret.
        const edit = open ? options[activeIndex]?.edit : null;
        if (edit) {
          event.preventDefault();
          edit.run();
        }
        break;
      }
      case 'Escape':
        if (open) {
          event.preventDefault();
          event.stopPropagation();
          setDismissed(true);
          setSearching(false);
          setActiveIndex(-1);
        } else if (draft !== null) {
          setDraft(null);
        }
        break;
    }
  };

  const message =
    status === 'loading'
      ? t('loading')
      : status === 'error'
        ? (errorMessage ?? t('error_unknown'))
        : t('no_suggestions');

  return (
    <div className={`${styles.field} ${styles[shape]}`}>
      {marker !== undefined && <span className={`${styles.marker} ${styles[marker]}`} />}
      <label htmlFor={inputId} className={marker === undefined ? styles.label : 'sr-only'}>
        {label}
      </label>
      <div className={styles.control}>
        <input
          ref={inputRef}
          id={inputId}
          className={`${styles.input} ${!focused && value !== null ? styles.covered : ''}`}
          type="text"
          role="combobox"
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={open && activeIndex >= 0 ? optionId(activeIndex) : undefined}
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          placeholder={placeholder ?? t('placeholder_place')}
          value={text}
          onFocus={(event) => {
            setFocused(true);
            setDismissed(false);
            event.target.select();
            onFocus?.();
          }}
          onBlur={() => {
            setFocused(false);
            setSearching(false);
            setDraft(null);
            setActiveIndex(-1);
          }}
          onChange={(event) => {
            setDraft(event.target.value);
            setSearching(true);
            setDismissed(false);
            setActiveIndex(-1);
            onQueryChange(event.target.value);
          }}
          onClick={() => setDismissed(false)}
          onKeyDown={handleKeyDown}
        />
        {!focused && value !== null && (
          <span className={styles.display} aria-hidden="true">
            {tag !== undefined && <b className={styles.tag}>{tag}</b>}
            {tag !== undefined && ' — '}
            {tag !== undefined ? addressOf(value) : plainText(value, undefined)}
          </span>
        )}
      </div>
      {trailing}
      <div className={styles.popover} hidden={!open}>
        <ul
          id={listId}
          role="listbox"
          aria-label={label}
          className={styles.list}
          aria-busy={picking}
          hidden={!hasOptions}
        >
          {options.map((option, index) => (
            <li
              key={option.id}
              id={optionId(index)}
              role="option"
              aria-selected={index === activeIndex}
              className={`${styles.option} ${option.setup ? styles.setup : ''}`}
              data-active={index === activeIndex}
              // Keeps focus in the input so the field's blur handler does not close the list first.
              onPointerDown={(event) => event.preventDefault()}
              onClick={option.choose}
            >
              {option.icon !== null && (
                <span className={styles.optionIcon}>
                  <Icon name={option.icon} size={16} />
                </span>
              )}
              <span className={styles.optionText}>
                <span className={styles.optionLabel}>{option.label}</span>
                {option.address !== '' && (
                  <span className={styles.optionAddress}>{option.address}</span>
                )}
              </span>
              {option.edit && (
                <button
                  type="button"
                  className={styles.optionEdit}
                  tabIndex={-1}
                  aria-label={option.edit.label}
                  onClick={(event) => {
                    // The row's own click would choose the place instead of editing it.
                    event.stopPropagation();
                    option.edit?.run();
                  }}
                >
                  <Icon name="edit" size={16} />
                </button>
              )}
            </li>
          ))}
        </ul>
        {!hasOptions && (
          <p className={styles.message} role="status">
            {message}
          </p>
        )}
      </div>
    </div>
  );
}
