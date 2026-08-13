import { fireEvent, render } from '@testing-library/react-native';

import {
  formatPlaybackSpeed,
  PLAYBACK_SPEED_OPTIONS,
  PlaybackSettingsSheet,
} from '@/components/playback-settings-sheet';

jest.mock('react-native-safe-area-context', () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('react-native-safe-area-context/jest/mock').default
);

const baseProps = {
  visible: true,
  playbackRate: 1,
  isImmersive: false,
  onClose: jest.fn(),
  onSelectPlaybackRate: jest.fn(),
  onToggleImmersive: jest.fn(),
};

describe('PlaybackSettingsSheet', () => {
  it('renders nothing while closed', async () => {
    const { queryByText } = await render(<PlaybackSettingsSheet {...baseProps} visible={false} />);

    expect(queryByText('Playback Settings')).toBeNull();
  });

  it('offers exactly the speeds the player supports today - 1×, 1.5×, 2× - and nothing invented', async () => {
    const { getByText, queryByText } = await render(<PlaybackSettingsSheet {...baseProps} />);

    expect(PLAYBACK_SPEED_OPTIONS).toEqual([1, 1.5, 2]);

    for (const speedOption of PLAYBACK_SPEED_OPTIONS) {
      expect(getByText(formatPlaybackSpeed(speedOption))).toBeTruthy();
    }

    expect(queryByText('0.75×')).toBeNull();
    expect(queryByText('1.25×')).toBeNull();
  });

  it('marks only the current playbackRate as selected', async () => {
    const { getByLabelText } = await render(
      <PlaybackSettingsSheet {...baseProps} playbackRate={1.5} />
    );

    expect(getByLabelText('Speed 1.5×').props.accessibilityState.selected).toBe(true);
    expect(getByLabelText('Speed 1×').props.accessibilityState.selected).toBe(false);
    expect(getByLabelText('Speed 2×').props.accessibilityState.selected).toBe(false);
  });

  it('reports the numeric rate when a speed entry is pressed', async () => {
    const onSelectPlaybackRate = jest.fn();
    const { getByLabelText } = await render(
      <PlaybackSettingsSheet {...baseProps} onSelectPlaybackRate={onSelectPlaybackRate} />
    );

    await fireEvent.press(getByLabelText('Speed 2×'));

    expect(onSelectPlaybackRate).toHaveBeenCalledWith(2);
  });

  it('reflects and toggles the immersive state through the switch', async () => {
    const onToggleImmersive = jest.fn();
    const { getByLabelText } = await render(
      <PlaybackSettingsSheet {...baseProps} isImmersive onToggleImmersive={onToggleImmersive} />
    );

    const immersiveSwitch = getByLabelText('Immersive Mode');

    expect(immersiveSwitch.props.value).toBe(true);

    await fireEvent(immersiveSwitch, 'valueChange', false);

    expect(onToggleImmersive).toHaveBeenCalledTimes(1);
  });

  it('omits the Fullscreen entry entirely when fullscreen is not available', async () => {
    const { queryByText } = await render(<PlaybackSettingsSheet {...baseProps} />);

    expect(queryByText('Fullscreen')).toBeNull();
  });

  it('renders the Fullscreen entry and invokes the provided action', async () => {
    const onEnterFullscreen = jest.fn();
    const { getByLabelText } = await render(
      <PlaybackSettingsSheet {...baseProps} onEnterFullscreen={onEnterFullscreen} />
    );

    await fireEvent.press(getByLabelText('Fullscreen'));

    expect(onEnterFullscreen).toHaveBeenCalledTimes(1);
  });

  it('closes from the backdrop dismiss area', async () => {
    const onClose = jest.fn();
    const { getByLabelText } = await render(<PlaybackSettingsSheet {...baseProps} onClose={onClose} />);

    await fireEvent.press(getByLabelText('Close playback settings'));

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('exposes no fake features and no infrastructure terminology', async () => {
    const { queryByText } = await render(
      <PlaybackSettingsSheet {...baseProps} onEnterFullscreen={jest.fn()} />
    );

    // No Download, no manual quality selector (future slice), and never
    // internal terms like HLS in user-facing UI.
    expect(queryByText(/download/i)).toBeNull();
    expect(queryByText(/quality/i)).toBeNull();
    expect(queryByText(/HLS/)).toBeNull();
  });
});
