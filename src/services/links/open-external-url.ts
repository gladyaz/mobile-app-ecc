import { Linking } from 'react-native';
import * as WebBrowser from 'expo-web-browser';

/**
 * Opens a public web page, and reports honestly when it cannot.
 *
 * EXTRACTED FROM `app/(tabs)/profile.tsx`, WHERE IT WAS A CLOSURE. It stopped
 * being one screen's private detail the moment a second surface needed the same
 * guarantee: `app/account-data.tsx` now offers the web account-deletion page to
 * an account that cannot delete itself in-app, and that row carries the same
 * weight as the Profile rows it sits beside. Two copies of a fallback chain is
 * how one of them quietly loses a branch.
 *
 * `openBrowserAsync` rather than `Linking.openURL` FIRST: it keeps the viewer
 * inside the app in a system browser sheet they can dismiss back to where they
 * were, instead of handing them off to a separate browser app and losing the
 * session's place.
 *
 * BUT IT REJECTS, and the rejection is not hypothetical: a device with no
 * browser exposing a Custom Tabs service, none matching the https VIEW intent,
 * a stripped OEM image, a managed profile, or a viewer who disabled Chrome.
 * Discarding that rejection turns a legally-required link into a row that
 * silently does nothing when tapped - the same dead-end shape this release is
 * removing everywhere else. So: fall back to the system browser, and only then
 * admit failure.
 *
 * Returns `true` when some browser accepted the URL, `false` when none did.
 * NEVER throws - a caller reacts to `false` by telling the viewer, not by
 * catching. That boolean is the whole point: it is what lets a caller say "this
 * link could not be opened" instead of appearing to have worked.
 */
export async function openExternalUrl(url: string): Promise<boolean> {
  try {
    await WebBrowser.openBrowserAsync(url);

    return true;
  } catch {
    try {
      await Linking.openURL(url);

      return true;
    } catch {
      return false;
    }
  }
}
