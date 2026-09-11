import { act, render } from '@testing-library/react-native';
import { AppState, Text } from 'react-native';

import { useAppForeground } from '@/hooks/use-app-foreground';

/**
 * Matches `use-interstitial-ad.test.tsx`'s established idiom for this exact
 * situation: `react-test-renderer`'s host config schedules some reconciler
 * work via a real `setTimeout`, not only microtasks, so a subscription set
 * up in a mount effect can otherwise still be un-registered by the time a
 * later `act()` in the same test fires a simulated event.
 */
function flushMacrotask(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function AppForegroundProbe() {
  const isAppForeground = useAppForeground();

  return <Text testID="probe">{String(isAppForeground)}</Text>;
}

let capturedListener: ((nextState: string) => void) | undefined;
let removeSpy: jest.Mock;

beforeEach(() => {
  capturedListener = undefined;
  removeSpy = jest.fn();

  jest.spyOn(AppState, 'addEventListener').mockImplementation(((
    _type: string,
    listener: (nextState: string) => void
  ) => {
    capturedListener = listener;
    return { remove: removeSpy };
  }) as typeof AppState.addEventListener);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('useAppForeground', () => {
  it('starts foreground when the current AppState is "active"', async () => {
    Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true });

    const { getByTestId } = await render(<AppForegroundProbe />);
    await flushMacrotask();

    expect(getByTestId('probe').props.children).toBe('true');
  });

  it('starts foreground for an unknown/null current state (Jest preset, or a momentary iOS cold-start gap)', async () => {
    Object.defineProperty(AppState, 'currentState', { value: null, configurable: true });

    const { getByTestId } = await render(<AppForegroundProbe />);
    await flushMacrotask();

    // Never stuck: unknown must not be treated as background, or the feed
    // would wait forever for a 'change' event that may never fire.
    expect(getByTestId('probe').props.children).toBe('true');
  });

  it('starts NOT foreground when the current AppState is already "background"', async () => {
    Object.defineProperty(AppState, 'currentState', { value: 'background', configurable: true });

    const { getByTestId } = await render(<AppForegroundProbe />);
    await flushMacrotask();

    expect(getByTestId('probe').props.children).toBe('false');
  });

  it('starts NOT foreground when the current AppState is already "inactive"', async () => {
    Object.defineProperty(AppState, 'currentState', { value: 'inactive', configurable: true });

    const { getByTestId } = await render(<AppForegroundProbe />);
    await flushMacrotask();

    expect(getByTestId('probe').props.children).toBe('false');
  });

  it('flips to false when a "change" event reports "background"', async () => {
    Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true });

    const { getByTestId } = await render(<AppForegroundProbe />);
    await flushMacrotask();

    expect(getByTestId('probe').props.children).toBe('true');

    await act(async () => {
      capturedListener?.('background');
      await flushMacrotask();
    });

    expect(getByTestId('probe').props.children).toBe('false');
  });

  it('flips back to true only on an explicit "active" event, not merely leaving background', async () => {
    Object.defineProperty(AppState, 'currentState', { value: 'background', configurable: true });

    const { getByTestId } = await render(<AppForegroundProbe />);
    await flushMacrotask();

    expect(getByTestId('probe').props.children).toBe('false');

    await act(async () => {
      capturedListener?.('inactive');
      await flushMacrotask();
    });

    // 'inactive' (a real iOS transitional state) is not 'active' - still
    // not foreground.
    expect(getByTestId('probe').props.children).toBe('false');

    await act(async () => {
      capturedListener?.('active');
      await flushMacrotask();
    });

    expect(getByTestId('probe').props.children).toBe('true');
  });

  it('unsubscribes its AppState listener on unmount', async () => {
    Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true });

    const { unmount } = await render(<AppForegroundProbe />);
    await flushMacrotask();

    expect(removeSpy).not.toHaveBeenCalled();

    unmount();
    await flushMacrotask();

    expect(removeSpy).toHaveBeenCalledTimes(1);
  });
});
