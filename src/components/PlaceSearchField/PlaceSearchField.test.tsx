import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Place, PlaceSuggestion } from '../../domain/types';
import { I18nProvider } from '../../i18n';
import {
  ProviderError,
  type DetailsRequest,
  type TrafficProvider,
} from '../../providers/trafficProvider';
import { PlaceSearchField } from './PlaceSearchField';

const part: PlaceSuggestion = {
  id: 'tomtom:abc',
  label: 'Part-Dieu',
  address: 'Part-Dieu, Lyon',
  ref: { type: 'pois', id: 'abc' },
};
const partPlace: Place = { ...part, position: { lat: 45.76, lon: 4.85 } };

const details = vi.fn<(request: DetailsRequest) => Promise<Place>>();
const provider: TrafficProvider = {
  suggest: () => Promise.resolve([part]),
  details,
  route: () => Promise.reject(new Error('unused')),
};

vi.mock('../../hooks/useTrafficProvider', () => ({ useTrafficProvider: () => provider }));

function setup(onSelect = vi.fn()) {
  render(
    <I18nProvider lang="en">
      <PlaceSearchField label="To" value={null} lang="en" onSelect={onSelect} />
    </I18nProvider>,
  );
  return onSelect;
}

async function typeAndPick() {
  await userEvent.type(screen.getByRole('combobox', { name: 'To' }), 'part');
  await userEvent.click(await screen.findByRole('option', { name: /Part-Dieu/ }));
}

beforeEach(() => {
  details.mockReset();
});

describe('PlaceSearchField', () => {
  it('hands the parent a place with coordinates once the details arrive', async () => {
    details.mockResolvedValue(partPlace);
    const onSelect = setup();

    await typeAndPick();

    await waitFor(() => expect(onSelect).toHaveBeenCalledWith(partPlace));
    expect(details.mock.calls[0]?.[0]).toMatchObject({ suggestion: part, lang: 'en' });
    expect(screen.getByRole('combobox')).toHaveAttribute('aria-expanded', 'false');
  });

  it('shows why the pick failed, keeps the field open and selects nothing', async () => {
    details.mockRejectedValue(new ProviderError('offline'));
    const onSelect = setup();

    await typeAndPick();

    expect(await screen.findByRole('status')).toHaveTextContent(/offline/i);
    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.getByRole('combobox')).toHaveAttribute('aria-expanded', 'true');
  });

  it('clears the failure as soon as the query changes', async () => {
    details.mockRejectedValue(new ProviderError('offline'));
    setup();
    await typeAndPick();
    await screen.findByRole('status');

    await userEvent.type(screen.getByRole('combobox'), 'x');

    await waitFor(() => expect(screen.queryByRole('status')).not.toBeInTheDocument());
    expect(await screen.findByRole('option', { name: /Part-Dieu/ })).toBeInTheDocument();
  });
});
