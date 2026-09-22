#!/usr/bin/env node
//
// Production iOS release preflight.
//
// The counterpart to `check-release-android.js`, and deliberately NOT a copy of
// it. The two platforms do not fail in the same ways:
//
//   - Android's signing story (upload keystore, keystore.properties, the
//     debug-certificate trap) has no iOS equivalent worth checking here.
//     Signing on iOS is managed by EAS or Xcode against an Apple account this
//     script cannot and must not read.
//   - `allowBackup` is an Android manifest flag. The equivalent exposure on iOS
//     does not exist: @react-native-async-storage excludes its own directory
//     from iCloud backup by default (RNCAsyncStorage.mm, the
//     `RCTAsyncStorageExcludeFromBackup` default), so there is nothing to
//     assert.
//   - `versionCode` is Android's monotonic integer; iOS uses `buildNumber`.
//   - iOS has FOUR required ids Android does not: the AdMob iOS app id, the
//     iOS interstitial unit, the Google iOS client id, and the reversed iOS
//     URL scheme. Three of them are runtime values; the fourth is read at
//     BUILD time and is the one people forget.
//
// It reads the SAME sources the build does - `.env` through `@expo/env` and the
// resolved Expo config through `expo/config` - so what it checks is what would
// actually ship rather than a restatement of it that can drift.
//
//   npm run release:preflight:ios
//
// It reads only. It never writes a file, never contacts a network, never reads
// a credential, and never invents a value: every finding names the thing to fix
// and stops.

const fs = require('fs');
const path = require('path');

const projectRoot = path.resolve(__dirname, '..');

// `@expo/env` picks which `.env*` files to load from NODE_ENV, and a release
// build is a production one. Without it the loader warns and falls back to a
// narrower set, so the check would be reading different values than the build
// it is vouching for. Set here rather than in the npm script so it holds
// however the file is invoked.
process.env.NODE_ENV = process.env.NODE_ENV || 'production';

require('@expo/env').load(projectRoot);

const { getConfig } = require('expo/config');

/** The bundle identifier registered with Apple for this app. */
const EXPECTED_BUNDLE_IDENTIFIER = 'com.spark.redpanda';

/**
 * Google's published SAMPLE AdMob publisher prefix. Every one of Google's test
 * app ids and test ad units carries it, so matching the PREFIX catches the
 * whole family - the sample app id, `TestIds.INTERSTITIAL`, and any other test
 * unit somebody pastes in - without this file having to enumerate them.
 */
const GOOGLE_SAMPLE_ADMOB_PUBLISHER = 'ca-app-pub-3940256099942544';

const GOOGLE_SIGN_IN_MODULE = '@react-native-google-signin/google-signin';
const APPLE_SIGN_IN_MODULE = 'expo-apple-authentication';
const ADMOB_MODULE = 'react-native-google-mobile-ads';

const GOOGLE_CLIENT_ID_SUFFIX = '.apps.googleusercontent.com';
const GOOGLE_REVERSED_SCHEME_PREFIX = 'com.googleusercontent.apps.';

const blockers = [];
const warnings = [];

function blocker(title, detail) {
  blockers.push({ title, detail });
}

function warning(title, detail) {
  warnings.push({ title, detail });
}

/**
 * Mirrors `readHttpsUrl` in src/constants/legal.ts. The app renders a legal row
 * only for a URL that parses as absolute https, so a value this rejects
 * produces NO row - checking the raw presence of the variable would vouch for a
 * build whose Profile screen has no privacy policy link at all.
 */
function isUsableLegalUrl(value) {
  if (!value) {
    return false;
  }

  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
}

// --- Backend ---------------------------------------------------------------

const apiBaseUrl = process.env.EXPO_PUBLIC_API_BASE_URL;

if (!apiBaseUrl) {
  blocker(
    'EXPO_PUBLIC_API_BASE_URL is not set',
    'Every backend call would throw ApiError MISSING_BASE_URL and the app would show its ' +
      'error state on every surface - a TestFlight build that looks broken on first launch. ' +
      'Set it to the production HTTPS backend.'
  );
} else {
  let parsed = null;

  try {
    parsed = new URL(apiBaseUrl);
  } catch {
    blocker(
      `EXPO_PUBLIC_API_BASE_URL is not a valid URL: "${apiBaseUrl}"`,
      'The app would be unable to reach any backend at all.'
    );
  }

  if (parsed && parsed.protocol !== 'https:') {
    blocker(
      `EXPO_PUBLIC_API_BASE_URL is not https: "${apiBaseUrl}"`,
      'iOS App Transport Security denies cleartext by default and this app declares no ' +
        'exception - `ios.infoPlist` carries no NSAppTransportSecurity override, and the ' +
        'LAN cleartext plugin is withAndroidManifest-only, so it has no iOS counterpart to ' +
        'quietly open one. Every request would simply fail. Point this at the https backend.'
    );
  }

  if (parsed && /^(localhost|127\.0\.0\.1|10\.0\.2\.2|\[?::1\]?)$/i.test(parsed.hostname)) {
    blocker(
      `EXPO_PUBLIC_API_BASE_URL points at the build machine: "${apiBaseUrl}"`,
      'On a phone, localhost is the phone. 10.0.2.2 is the Android emulator alias for its ' +
        'host and means nothing on iOS at all. Neither resolves to your backend on a ' +
        "tester's device."
    );
  }

  if (parsed && /^(10|127)\.|^192\.168\.|^172\.(1[6-9]|2[0-9]|3[01])\./.test(parsed.hostname)) {
    blocker(
      `EXPO_PUBLIC_API_BASE_URL is a private LAN address: "${apiBaseUrl}"`,
      'Reachable only from the same Wi-Fi as the build machine. A TestFlight tester is not ' +
        'on your Wi-Fi.'
    );
  }
}

// --- Build-intent flags ----------------------------------------------------

const releaseUnsafeFlags = [
  [
    'EXPO_PUBLIC_DEMO_MODE',
    'The offline showcase: login accepts ANY credentials locally and mints synthetic tokens, ' +
      'the catalog is bundled clips, ads are off. See src/services/demo/demo-mode.ts.',
  ],
  [
    'EXPO_PUBLIC_USE_MOCK_DATA',
    'Serves the bundled mock catalog instead of the backend on every catalog surface.',
  ],
  [
    'EXPO_PUBLIC_INCLUDE_QA_FIXTURES',
    'Appends the synthetic "QA 16:9 FIXTURE - SYNTHETIC TEST VIDEO" card to the catalog.',
  ],
];

for (const [key, detail] of releaseUnsafeFlags) {
  if (process.env[key] === 'true') {
    blocker(`${key}=true`, detail);
  }
}

if (process.env.EXPO_PUBLIC_WHATSAPP_AUTH_ENABLED === 'true') {
  blocker(
    'EXPO_PUBLIC_WHATSAPP_AUTH_ENABLED=true',
    'This offers a WhatsApp sign-in button. docs/api-contract.md records that the backend ' +
      '"CANNOT be enabled in production - only a `fake` driver exists and the process refuses ' +
      'to boot with WhatsApp enabled outside development/test", so a deployed server answers ' +
      'every attempt with 503 WHATSAPP_AUTH_DISABLED. An App Store reviewer who taps it finds ' +
      'a sign-in method that cannot work, which is guideline 2.1 (App Completeness). See ' +
      'src/services/auth/provider-availability.ts.'
  );
}

if (process.env.EXPO_PUBLIC_HLS_PLAYBACK_ENABLED === 'false') {
  warning(
    'EXPO_PUBLIC_HLS_PLAYBACK_ENABLED=false',
    'HLS playback is DISABLED, and this is a kill switch, not a fallback: every HLS-backed ' +
      'episode resolves to "Video unavailable" with no MP4 to fall back to. A reviewer would ' +
      'meet an app whose main content does not play. Intended only as a deliberate rollback.'
  );
}

// --- Legal and support surfaces --------------------------------------------

if (!isUsableLegalUrl(process.env.EXPO_PUBLIC_PRIVACY_POLICY_URL)) {
  blocker(
    'EXPO_PUBLIC_PRIVACY_POLICY_URL is not set to an https URL',
    'App Store Connect requires a privacy policy URL for every app, and this one collects ' +
      "account data and serves ads. It is also what the Profile screen's Privacy Policy row " +
      'opens; without it that row is not rendered at all (src/constants/legal.ts). It cannot ' +
      'be guessed, and a link that 404s is worse than no link.'
  );
}

if (!isUsableLegalUrl(process.env.EXPO_PUBLIC_ACCOUNT_DELETION_URL)) {
  blocker(
    'EXPO_PUBLIC_ACCOUNT_DELETION_URL is not set to an https URL',
    'Guideline 5.1.1(v) requires an app that supports account creation to let deletion be ' +
      'STARTED from inside the app. Most accounts now COMPLETE it in-app: the backend ' +
      'verifies a proof appropriate to the identity (password, a fresh Google ID token, or ' +
      'a fresh nonce-bound Apple identity token), so a passwordless Google or Apple account ' +
      'is no longer a dead end. This URL remains the honest fallback for the case that is ' +
      'still reachable - an account whose only verifiable method this build does not ' +
      'present, or a server with that provider switched off, where ' +
      'GET /users/me/deletion/methods returns an empty list. Without it src/app/account-data.tsx ' +
      'has nothing to offer such an account but an explanation, which is the shape reviewers ' +
      'reject.'
  );
}

if (!isUsableLegalUrl(process.env.EXPO_PUBLIC_SUPPORT_URL)) {
  blocker(
    'EXPO_PUBLIC_SUPPORT_URL is not set to an https URL',
    'App Review expects reachable support contact information. Without it the Profile screen ' +
      'renders no Pusat Bantuan row, and a viewer who cannot resolve something in-app has ' +
      'nowhere to go. See src/constants/legal.ts.'
  );
}

if (!isUsableLegalUrl(process.env.EXPO_PUBLIC_TERMS_URL)) {
  warning(
    'EXPO_PUBLIC_TERMS_URL is not set to an https URL',
    'Optional. Apple falls back to the standard EULA when no custom terms are supplied. The ' +
      'Profile screen simply renders no Terms row.'
  );
}

// --- Google Sign-In --------------------------------------------------------
//
// Three values, and getting a SUBSET of them is worse than getting none: the
// login button's visibility is gated on the WEB client id alone
// (src/services/auth/provider-availability.ts), so a build with the web id and
// without the iOS pair renders a button whose native sheet cannot complete.

const googleWebClientId = process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID;
const googleIosClientId = process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID;
const googleIosUrlScheme = process.env.EXPO_PUBLIC_GOOGLE_IOS_URL_SCHEME;

if (!googleWebClientId) {
  blocker(
    'EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID is not set',
    'Google mints the ID token against the WEB client on iOS exactly as on Android, and the ' +
      "backend's GOOGLE_OAUTH_CLIENT_IDS allowlist verifies that audience. Without it the " +
      'Google button is not rendered at all in a release build, so the two iOS values below ' +
      'would be paid for and unused.'
  );
}

if (!googleIosClientId) {
  blocker(
    'EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID is not set',
    'src/services/auth/google-sign-in-contract.ts requires it on iOS specifically (this app ' +
      'ships no GoogleService-Info.plist for the SDK to read it from), so sign-in resolves to ' +
      'its "not configured" state. Create an OAuth client of type iOS, bound to bundle id ' +
      `${EXPECTED_BUNDLE_IDENTIFIER}, in the same Google Cloud project as the web client.`
  );
} else if (!googleIosClientId.endsWith(GOOGLE_CLIENT_ID_SUFFIX)) {
  blocker(
    `EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID is not a Google client id: "${googleIosClientId}"`,
    `A Google OAuth client id ends with "${GOOGLE_CLIENT_ID_SUFFIX}". This looks like the ` +
      'reversed URL scheme, a project number, or a paste of the wrong field.'
  );
}

if (!googleIosUrlScheme) {
  blocker(
    'EXPO_PUBLIC_GOOGLE_IOS_URL_SCHEME is not set',
    'This one is read at BUILD time by app.config.js, not at runtime. Without it the ' +
      `${GOOGLE_SIGN_IN_MODULE} config plugin is skipped entirely, Info.plist gets no ` +
      'CFBundleURLTypes entry, and Google cannot hand control back to the app - while the ' +
      'button still renders, because that is gated on the web client id. Set it to the ' +
      'REVERSED iOS client id and run `npx expo prebuild --platform ios --clean` again; ' +
      'setting it after a prebuild changes nothing.'
  );
} else if (!googleIosUrlScheme.startsWith(GOOGLE_REVERSED_SCHEME_PREFIX)) {
  blocker(
    `EXPO_PUBLIC_GOOGLE_IOS_URL_SCHEME is not a reversed client id: "${googleIosUrlScheme}"`,
    `It must start with "${GOOGLE_REVERSED_SCHEME_PREFIX}". The config plugin's own ` +
      'validateOptions throws on anything else, so this would fail the prebuild rather than ' +
      'the build - later, and with a less legible message.'
  );
}

// The reversed scheme is mechanically derived from the client id. Checking that
// they agree catches the mistake this pair is actually prone to: two values
// copied from two different OAuth clients, each individually well-formed.
if (
  googleIosClientId &&
  googleIosUrlScheme &&
  googleIosClientId.endsWith(GOOGLE_CLIENT_ID_SUFFIX) &&
  googleIosUrlScheme.startsWith(GOOGLE_REVERSED_SCHEME_PREFIX)
) {
  const expectedScheme =
    GOOGLE_REVERSED_SCHEME_PREFIX + googleIosClientId.slice(0, -GOOGLE_CLIENT_ID_SUFFIX.length);

  if (googleIosUrlScheme !== expectedScheme) {
    blocker(
      'EXPO_PUBLIC_GOOGLE_IOS_URL_SCHEME does not match EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID',
      'The reversed scheme is the client id with its suffix removed and ' +
        `"${GOOGLE_REVERSED_SCHEME_PREFIX}" in front. These two describe different OAuth ` +
        'clients, so Google would refuse the callback at runtime even though both values look ' +
        'well-formed on their own.'
    );
  }
}

// --- AdMob -----------------------------------------------------------------

const adMobIosAppId = process.env.EXPO_PUBLIC_ADMOB_IOS_APP_ID;

if (!adMobIosAppId) {
  blocker(
    'EXPO_PUBLIC_ADMOB_IOS_APP_ID is not set',
    "app.json's committed default is Google's SAMPLE app id, which app.config.js leaves in " +
      'place when this is unset. It is baked into Info.plist as GADApplicationIdentifier, so ' +
      "a store build would register under Google's sample account. Register an iOS app in " +
      `AdMob against ${EXPECTED_BUNDLE_IDENTIFIER} - it is a DIFFERENT id from the Android ` +
      'one - and set this.'
  );
} else if (adMobIosAppId.startsWith(GOOGLE_SAMPLE_ADMOB_PUBLISHER)) {
  blocker(
    `EXPO_PUBLIC_ADMOB_IOS_APP_ID is Google's public SAMPLE id: "${adMobIosAppId}"`,
    "Set it to this project's real AdMob iOS app id. The sample cannot simply be emptied: " +
      'the native SDK crashes on launch on an empty app id, which is why the committed ' +
      'default exists at all.'
  );
}

const adMobIosAdUnit = process.env.EXPO_PUBLIC_ADMOB_INTERSTITIAL_AD_UNIT_IOS;

if (!adMobIosAdUnit) {
  blocker(
    'EXPO_PUBLIC_ADMOB_INTERSTITIAL_AD_UNIT_IOS is not set',
    "`resolveAdUnitId` falls back to Google's published TEST interstitial when this is unset " +
      '(src/services/ads/interstitial-adapter.ts), so the build would interrupt real users ' +
      'with a full-screen sample ad carrying a "Test Ad" watermark, earning nothing. The app ' +
      'id and the unit id are one decision: a build with one and not the other cannot serve a ' +
      'real ad.'
  );
} else if (adMobIosAdUnit.startsWith(GOOGLE_SAMPLE_ADMOB_PUBLISHER)) {
  blocker(
    `EXPO_PUBLIC_ADMOB_INTERSTITIAL_AD_UNIT_IOS is a Google TEST unit: "${adMobIosAdUnit}"`,
    'Every Google test unit carries the sample publisher prefix. A test ad shown to a real ' +
      "viewer is fabricated content presented as this app's own monetization, and it earns " +
      'nothing. Use the unit from your own AdMob iOS app.'
  );
}

// --- Resolved Expo config --------------------------------------------------

const { exp } = getConfig(projectRoot, {
  skipSDKVersionRequirement: true,
  isPublicConfig: true,
});

const ios = exp.ios || {};

if (ios.bundleIdentifier !== EXPECTED_BUNDLE_IDENTIFIER) {
  blocker(
    `ios.bundleIdentifier is "${ios.bundleIdentifier}", not "${EXPECTED_BUNDLE_IDENTIFIER}"`,
    'That string is the app identity Apple registered the App ID, the App Store Connect ' +
      'record, the Google iOS OAuth client and the AdMob iOS app against. A build with any ' +
      'other value cannot be uploaded to that record, and every one of those integrations ' +
      'would reject it.'
  );
}

if (!ios.buildNumber) {
  blocker(
    'ios.buildNumber is not set in app.json',
    'It becomes CFBundleVersion. Absent, Expo defaults it to "1" - the first upload ' +
      'succeeds and every later one is rejected by App Store Connect as a duplicate build ' +
      "number, which is discovered only after a full build has been spent. Set it " +
      "explicitly, or let the eas.json production profile's ios.autoIncrement own it."
  );
}

// `exp.slug` is the scaffold identity; `exp.name` is the label under the icon
// and the name a reviewer sees on the device.
if (!exp.name || exp.name === 'mobile-app-ecc' || exp.name === exp.slug) {
  blocker(
    `App display name is still a placeholder: "${exp.name}"`,
    'This becomes CFBundleDisplayName - the label under the home-screen icon. It should be ' +
      'the product name, and it should agree with the App Store Connect record, or the ' +
      'listing and the installed app disagree about what the app is called (guideline 2.3.7).'
  );
}

if (!ios.infoPlist || ios.infoPlist.ITSAppUsesNonExemptEncryption !== false) {
  warning(
    'ios.infoPlist.ITSAppUsesNonExemptEncryption is not set to false',
    'Not a distribution blocker, but App Store Connect holds every upload behind an export ' +
      'compliance question until it is answered. This app uses only standard HTTPS, so ' +
      'declaring it once in app.json removes that prompt from every future TestFlight build.'
  );
}

const plugins = exp.plugins || [];

function findPlugin(name) {
  return plugins.find((plugin) => (Array.isArray(plugin) ? plugin[0] : plugin) === name);
}

// The end-to-end check that the URL scheme actually took effect. The env var
// above can be set in a shell the build never sees; this asserts the plugin is
// in the config that prebuild will consume.
if (!findPlugin(GOOGLE_SIGN_IN_MODULE)) {
  blocker(
    `The ${GOOGLE_SIGN_IN_MODULE} config plugin is not in the resolved config`,
    'app.config.js adds it only when EXPO_PUBLIC_GOOGLE_IOS_URL_SCHEME is present in the ' +
      'environment it is evaluated in. Its absence here means the next prebuild writes no ' +
      'CFBundleURLTypes entry, whatever the shell that ran this check believes.'
  );
}


// ===================== SIGN IN WITH APPLE =====================
//
// TWO INDEPENDENT SWITCHES, BOTH REQUIRED, AND THEY FAIL DIFFERENTLY.
//
//   `ios.usesAppleSignIn` is what makes prebuild write the
//   `com.apple.developer.applesignin` ENTITLEMENT. Without it the binary does
//   not claim the capability, and the sheet fails at runtime on a real device
//   with an opaque authorization error - after review has already started.
//
//   The config plugin is what LINKS the native module. Without it
//   `AppleAuthentication.isAvailableAsync()` answers false, the login screen
//   hides the button, and the app silently ships with no Apple sign-in at all
//   - which is itself a rejection under guideline 4.8 for an app that offers
//   Google.
//
// The first failure is loud and the second is silent, so both are blockers.
if (ios.usesAppleSignIn !== true) {
  blocker(
    'ios.usesAppleSignIn is not true in app.json',
    'This is the flag that makes `expo prebuild` emit the ' +
      'com.apple.developer.applesignin entitlement. Without the entitlement the App ID ' +
      'capability is not claimed by the binary, and Sign in with Apple fails at runtime on ' +
      'a real device no matter how the App ID is configured in the developer portal.'
  );
}

if (!findPlugin(APPLE_SIGN_IN_MODULE)) {
  blocker(
    `The ${APPLE_SIGN_IN_MODULE} config plugin is not in the resolved config`,
    'Without it the native module is not linked, isAvailableAsync() answers false, and the ' +
      'login screen hides the Apple button - so the build ships with Google sign-in and no ' +
      'Apple equivalent. App Store Review guideline 4.8 requires an app offering a ' +
      'third-party social login to offer a privacy-preserving alternative, and Sign in with ' +
      'Apple is the one this app implements.'
  );
}

const adMobPlugin = findPlugin(ADMOB_MODULE);
const resolvedIosAppId = Array.isArray(adMobPlugin) && adMobPlugin[1] && adMobPlugin[1].iosAppId;

if (!adMobPlugin) {
  blocker(
    `The ${ADMOB_MODULE} config plugin is not in the resolved config`,
    'Without it Info.plist carries no GADApplicationIdentifier, and the native SDK crashes on ' +
      'launch rather than running without ads.'
  );
} else if (
  typeof resolvedIosAppId === 'string' &&
  resolvedIosAppId.startsWith(GOOGLE_SAMPLE_ADMOB_PUBLISHER)
) {
  blocker(
    `The resolved AdMob iosAppId is Google's SAMPLE id: "${resolvedIosAppId}"`,
    'Checked on the RESOLVED config rather than only on the environment, because that is the ' +
      'value app.config.js will actually hand to the plugin and prebuild will actually write.'
  );
}

// --- App icon --------------------------------------------------------------
//
// A WARNING, not a blocker: the blockers above are the ones that make a build
// undistributable, and a placeholder icon still installs and runs. It is here
// because it is the single most certain App Review rejection this repository
// currently carries, and finding it at review time costs a review cycle.

const EXPO_TEMPLATE_ICON_ASSETS = path.join(projectRoot, 'assets', 'expo.icon', 'Assets');

if (fs.existsSync(EXPO_TEMPLATE_ICON_ASSETS)) {
  const hasExpoSymbolLayer = fs
    .readdirSync(EXPO_TEMPLATE_ICON_ASSETS)
    .some((entry) => entry.toLowerCase().startsWith('expo-symbol'));

  if (hasExpoSymbolLayer) {
    warning(
      'ios.icon is still the Expo scaffold icon',
      "assets/expo.icon composes Expo's own symbol over a blueprint grid - the icon every " +
        'new Expo project starts with. Guideline 4.3 / 2.3.8 treats a placeholder icon as ' +
        'grounds for rejection, and it cannot be fixed after upload without a new build. ' +
        'Replace the layers in assets/expo.icon (and assets/images/icon.png, which Android ' +
        'uses).'
    );
  }
}

// --- Report ----------------------------------------------------------------

function print(heading, entries) {
  if (entries.length === 0) {
    return;
  }

  console.log(`\n${heading}\n`);

  for (const { title, detail } of entries) {
    console.log(`  - ${title}`);
    console.log(`      ${detail}`);
  }
}

print(`BLOCKERS (${blockers.length})`, blockers);
print(`WARNINGS (${warnings.length})`, warnings);

if (blockers.length > 0) {
  console.log(
    '\nNot ready for App Store / TestFlight distribution. See docs/release-readiness-ios.md.\n'
  );
  process.exit(1);
}

console.log(
  warnings.length > 0
    ? '\nNo blockers. Review the warnings above before uploading.\n'
    : '\nNo blockers and no warnings.\n'
);
