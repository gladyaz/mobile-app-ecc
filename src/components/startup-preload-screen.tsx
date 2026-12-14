import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';

import { FontFamily, Palette, Typography } from '@/constants/theme';
import { useTranslation } from '@/stores/language';

/**
 * Phase 5 startup-preload UI. Shown only on the SLOW path - after the native
 * splash and its brand overlay animation have already finished, while the
 * startup gate (`useAppStartup`) is still waiting on the initial feed and/or
 * the first item's playback warmup. The fast path never mounts this at all.
 *
 * Deliberately minimal: no fake percentage progress, no heavy asset, no
 * motion beyond the platform `ActivityIndicator`'s own spin - matching the
 * product's existing loading-state convention (Home's centered spinner,
 * Discover's static skeleton) rather than looking like an installer.
 */
export function StartupPreloadScreen() {
  const { t } = useTranslation();

  return (
    <View
      style={styles.container}
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={t('startup.preparingA11y')}
      accessibilityLiveRegion="polite">
      <View style={styles.brand}>
        <Text style={styles.brandText}>Red Panda</Text>
        <View style={styles.brandDot} />
      </View>
      <ActivityIndicator color={Palette.primary} size="large" style={styles.indicator} />
      <Text style={styles.copy}>{t('startup.preparing')}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 16,
    backgroundColor: Palette.background,
  },
  brand: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  brandText: {
    ...Typography.title,
    color: Palette.text,
  },
  brandDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: Palette.brandRed,
  },
  indicator: {
    marginTop: 8,
  },
  copy: {
    fontSize: 14,
    fontFamily: FontFamily.regular,
    color: Palette.textSecondary,
  },
});
