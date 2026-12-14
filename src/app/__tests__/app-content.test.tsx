import { fireEvent, render } from '@testing-library/react-native';

import { AppContent } from '@/app/_layout';
import { useAppStartup } from '@/hooks/use-app-startup';
import type { StartupPhase } from '@/services/startup/startup-types';

jest.mock('@/hooks/use-app-startup', () => ({ useAppStartup: jest.fn() }));

jest.mock('expo-splash-screen', () => ({
  preventAutoHideAsync: jest.fn(),
  hideAsync: jest.fn(),
}));

jest.mock('expo-router', () => ({
  DarkTheme: { dark: true, colors: {} },
  ThemeProvider: ({ children }: { children?: React.ReactNode }) => children,
  Stack: Object.assign(
    ({ children }: { children?: React.ReactNode }) => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const ReactModule = require('react');
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { View } = require('react-native');

      return ReactModule.createElement(View, { testID: 'mock-stack' }, children);
    },
    { Screen: () => null }
  ),
}));

jest.mock('@/components/animated-icon', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ReactModule = require('react');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { Pressable, Text } = require('react-native');

  return {
    AnimatedSplashOverlay: ({ onHidden }: { onHidden?: () => void }) =>
      ReactModule.createElement(
        Pressable,
        { testID: 'mock-overlay', onPress: onHidden },
        ReactModule.createElement(Text, null, 'overlay')
      ),
  };
});

jest.mock('@/components/startup-preload-screen', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ReactModule = require('react');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { Text } = require('react-native');

  return {
    StartupPreloadScreen: () => ReactModule.createElement(Text, { testID: 'mock-preload' }, 'preload'),
  };
});

jest.mock('@/components/ads-bridge', () => ({ AdsBridge: () => null }));
jest.mock('@/services/demo/demo-mode', () => ({ isDemoMode: () => false }));

const mockedUseAppStartup = useAppStartup as jest.MockedFunction<typeof useAppStartup>;

function mockPhase(phase: StartupPhase, isReady: boolean) {
  mockedUseAppStartup.mockReturnValue({
    phase,
    isReady,
    timings: {
      sessionRestoredAt: null,
      feedReadyAt: null,
      playbackPreparedAt: null,
      readyAt: null,
    },
  });
}

describe('AppContent - the startup gate wiring', () => {
  it('renders nothing while restoring the session, exactly like the pre-existing splash gate', async () => {
    mockPhase('restoring-session', false);

    const { toJSON } = await render(<AppContent />);

    expect(toJSON()).toBeNull();
  });

  it('shows the brand overlay first, once session restoration finishes - even when the gate is already ready', async () => {
    mockPhase('ready', true);

    const { getByTestId, queryByTestId } = await render(<AppContent />);

    expect(getByTestId('mock-overlay')).toBeTruthy();
    expect(queryByTestId('mock-stack')).toBeNull();
    expect(queryByTestId('mock-preload')).toBeNull();
  });

  it('the FAST path: Home mounts immediately once the overlay finishes, with no preload screen ever shown', async () => {
    mockPhase('ready', true);

    const { getByTestId, queryByTestId } = await render(<AppContent />);

    await fireEvent.press(getByTestId('mock-overlay'));

    expect(queryByTestId('mock-preload')).toBeNull();
    expect(getByTestId('mock-stack')).toBeTruthy();
  });

  it('the SLOW path: shows the preload screen once the overlay finishes but the gate is not ready yet', async () => {
    mockPhase('loading-initial-feed', false);

    const { getByTestId, queryByTestId } = await render(<AppContent />);

    await fireEvent.press(getByTestId('mock-overlay'));

    expect(getByTestId('mock-preload')).toBeTruthy();
    expect(queryByTestId('mock-stack')).toBeNull();
  });

  it('transitions from the preload screen to Home, without ever unmounting and remounting the overlay or double-showing Home', async () => {
    mockPhase('loading-initial-feed', false);

    const { getByTestId, queryByTestId, rerender } = await render(<AppContent />);

    await fireEvent.press(getByTestId('mock-overlay'));
    expect(getByTestId('mock-preload')).toBeTruthy();

    mockPhase('ready', true);
    await rerender(<AppContent />);

    expect(queryByTestId('mock-preload')).toBeNull();
    expect(queryByTestId('mock-overlay')).toBeNull();
    expect(getByTestId('mock-stack')).toBeTruthy();
  });

  it('mounts the Stack (and therefore Home) exactly once, even across further re-renders once ready', async () => {
    mockPhase('ready', true);

    const { getByTestId, rerender } = await render(<AppContent />);

    await fireEvent.press(getByTestId('mock-overlay'));
    expect(getByTestId('mock-stack')).toBeTruthy();

    await rerender(<AppContent />);
    await rerender(<AppContent />);

    // A single `getByTestId` throws on more than one match, so this alone
    // proves the Stack was never duplicated across the re-renders above.
    expect(getByTestId('mock-stack')).toBeTruthy();
  });

  it('a degraded-ready phase still reveals Home (not the preload screen) once the overlay finishes', async () => {
    mockPhase('degraded-ready', true);

    const { getByTestId, queryByTestId } = await render(<AppContent />);

    await fireEvent.press(getByTestId('mock-overlay'));

    expect(queryByTestId('mock-preload')).toBeNull();
    expect(getByTestId('mock-stack')).toBeTruthy();
  });

  it('an error-recoverable phase still reveals Home so its existing error/retry UI can take over', async () => {
    mockPhase('error-recoverable', true);

    const { getByTestId, queryByTestId } = await render(<AppContent />);

    await fireEvent.press(getByTestId('mock-overlay'));

    expect(queryByTestId('mock-preload')).toBeNull();
    expect(getByTestId('mock-stack')).toBeTruthy();
  });
});
