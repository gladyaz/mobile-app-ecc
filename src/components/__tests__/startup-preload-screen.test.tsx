import { render } from '@testing-library/react-native';

import { StartupPreloadScreen } from '@/components/startup-preload-screen';

describe('StartupPreloadScreen', () => {
  it('renders the Red Panda wordmark and the Indonesian-default preparing copy', async () => {
    const { getByText } = await render(<StartupPreloadScreen />);

    expect(getByText('Red Panda')).toBeTruthy();
    expect(getByText('Menyiapkan tontonan...')).toBeTruthy();
  });

  it('exposes an accessible, screen-reader-reachable busy indicator', async () => {
    const { getByRole } = await render(<StartupPreloadScreen />);

    const progress = getByRole('progressbar');

    expect(progress.props.accessibilityLabel).toBe('Menyiapkan aplikasi');
    expect(progress.props.accessibilityLiveRegion).toBe('polite');
  });

  it('renders no fake percentage/progress-number copy', async () => {
    const { queryByText } = await render(<StartupPreloadScreen />);

    expect(queryByText(/%/)).toBeNull();
  });
});
