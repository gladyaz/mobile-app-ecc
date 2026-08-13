import { Modal, Pressable, StyleSheet, Switch, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { FontFamily, Palette, Radius } from '@/constants/theme';

/**
 * The only playback speeds the player exposes to users. The sheet is a UI
 * entry point over the active player's own `playbackRate` state - it never
 * holds a parallel copy of the rate. Manual quality selection is
 * deliberately absent: rendition choice belongs to a future slice, and no
 * non-functional placeholder is rendered for it.
 */
export const PLAYBACK_SPEED_OPTIONS = [1, 1.5, 2] as const;

export function formatPlaybackSpeed(rate: number) {
  return `${rate}×`;
}

type PlaybackSettingsSheetProps = {
  readonly visible: boolean;
  readonly playbackRate: number;
  readonly isImmersive: boolean;
  readonly onClose: () => void;
  readonly onSelectPlaybackRate: (rate: number) => void;
  readonly onToggleImmersive: () => void;
  /** Present only when the video supports fullscreen (horizontal footage). */
  readonly onEnterFullscreen?: () => void;
  /**
   * Fires after the Modal's dismissal transition fully completes (iOS
   * only, per React Native's Modal). Used to defer actions that would
   * conflict with an in-flight dismissal - e.g. presenting native
   * fullscreen.
   */
  readonly onDismissed?: () => void;
};

/**
 * Bottom sheet opened by the feed's vertical-ellipsis overflow button.
 * Purely presentational: opening or closing it must never pause, reload,
 * or re-authorize playback - the video keeps playing underneath the
 * transparent Modal.
 */
export function PlaybackSettingsSheet({
  visible,
  playbackRate,
  isImmersive,
  onClose,
  onSelectPlaybackRate,
  onToggleImmersive,
  onEnterFullscreen,
  onDismissed,
}: PlaybackSettingsSheetProps) {
  const insets = useSafeAreaInsets();

  return (
    <Modal
      animationType="slide"
      onDismiss={onDismissed}
      onRequestClose={onClose}
      testID="playback-settings-modal"
      transparent
      visible={visible}>
      <View style={styles.backdrop}>
        <Pressable
          accessibilityLabel="Close playback settings"
          accessibilityRole="button"
          onPress={onClose}
          style={styles.backdropDismissArea}
        />
        <View style={[styles.sheet, { paddingBottom: 20 + insets.bottom }]}>
          <View style={styles.grabber} />
          <Text style={styles.title}>Playback Settings</Text>

          <Text style={styles.sectionLabel}>Speed</Text>
          <View style={styles.speedRow}>
            {PLAYBACK_SPEED_OPTIONS.map((speedOption) => {
              const isSelected = playbackRate === speedOption;

              return (
                <Pressable
                  accessibilityLabel={`Speed ${formatPlaybackSpeed(speedOption)}`}
                  accessibilityRole="button"
                  accessibilityState={{ selected: isSelected }}
                  key={speedOption}
                  onPress={() => onSelectPlaybackRate(speedOption)}
                  style={({ pressed }) => [
                    styles.speedOption,
                    isSelected && styles.speedOptionSelected,
                    pressed && styles.pressed,
                  ]}>
                  <Text
                    style={[styles.speedOptionText, isSelected && styles.speedOptionTextSelected]}>
                    {formatPlaybackSpeed(speedOption)}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <View style={styles.row}>
            <Text style={styles.rowLabel}>Immersive Mode</Text>
            <Switch
              accessibilityLabel="Immersive Mode"
              ios_backgroundColor={Palette.surfaceMuted}
              onValueChange={onToggleImmersive}
              thumbColor="#fff"
              trackColor={{ false: Palette.surfaceMuted, true: Palette.primary }}
              value={isImmersive}
            />
          </View>

          {onEnterFullscreen ? (
            <Pressable
              accessibilityLabel="Fullscreen"
              accessibilityRole="button"
              onPress={onEnterFullscreen}
              style={({ pressed }) => [styles.row, pressed && styles.pressed]}>
              <Text style={styles.rowLabel}>Fullscreen</Text>
              <Text style={styles.rowChevron}>{'›'}</Text>
            </Pressable>
          ) : null}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: 'rgba(0, 0, 0, 0.45)',
  },
  backdropDismissArea: {
    flex: 1,
  },
  sheet: {
    paddingHorizontal: 20,
    paddingTop: 10,
    borderTopLeftRadius: Radius.xxl,
    borderTopRightRadius: Radius.xxl,
    backgroundColor: Palette.surface,
    borderWidth: 1,
    borderBottomWidth: 0,
    borderColor: Palette.border,
  },
  grabber: {
    alignSelf: 'center',
    width: 36,
    height: 4,
    borderRadius: Radius.pill,
    backgroundColor: Palette.border,
  },
  title: {
    marginTop: 14,
    marginBottom: 4,
    fontSize: 17,
    fontFamily: FontFamily.extraBold,
    color: Palette.text,
  },
  sectionLabel: {
    marginTop: 14,
    fontSize: 12,
    fontFamily: FontFamily.semiBold,
    letterSpacing: 0.4,
    textTransform: 'uppercase',
    color: Palette.textSecondary,
  },
  speedRow: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 10,
  },
  speedOption: {
    flex: 1,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: Radius.md,
    borderWidth: 1,
    borderColor: Palette.border,
    backgroundColor: Palette.surfaceMuted,
  },
  speedOptionSelected: {
    borderColor: Palette.primary,
    backgroundColor: 'rgba(255, 122, 26, 0.16)',
  },
  speedOptionText: {
    fontSize: 15,
    fontFamily: FontFamily.bold,
    color: Palette.textSecondary,
  },
  speedOptionTextSelected: {
    color: Palette.primary,
  },
  row: {
    minHeight: 52,
    marginTop: 6,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  rowLabel: {
    fontSize: 15,
    fontFamily: FontFamily.semiBold,
    color: Palette.text,
  },
  rowChevron: {
    fontSize: 22,
    lineHeight: 24,
    fontFamily: FontFamily.bold,
    color: Palette.textMuted,
  },
  pressed: {
    opacity: 0.7,
  },
});
