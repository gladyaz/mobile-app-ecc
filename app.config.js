const fs = require('fs');
const path = require('path');

const packageJson = require('./package.json');

const ADMOB_MODULE = 'react-native-google-mobile-ads';
const GOOGLE_SIGN_IN_MODULE = '@react-native-google-signin/google-signin';

/**
 * The gitignored directories holding the offline showcase's bundled clips and
 * posters. Kept in step with the same list in `metro.config.js`, which is what
 * makes a build WITHOUT them possible at all.
 */
const BUNDLED_DEMO_MEDIA_DIRECTORIES = ['assets/videos', 'assets/thumbnails'];

/**
 * The reversed iOS OAuth client ID (`com.googleusercontent.apps.<id>`).
 * A public client identifier, not a secret - but still project-specific, so
 * it comes from the environment and is never committed. See .env.example.
 */
const GOOGLE_IOS_URL_SCHEME_ENV_KEY = 'EXPO_PUBLIC_GOOGLE_IOS_URL_SCHEME';

/**
 * app.json holds the production configuration. This file only subtracts from
 * it for the offline demo build, and refuses to let that subtraction leak into
 * a production build unnoticed.
 *
 * Background: the demo build used to drop the AdMob native module because
 * `play-services-ads:25.4.0` ships Kotlin 2.3.0 metadata that a 2.1.x
 * toolchain cannot read. That conflict is FIXED: the root Kotlin Gradle
 * plugin is pinned to 2.2.21 (see plugins/with-root-kotlin-gradle-plugin.js
 * for why expo-build-properties alone could not do it), so the exclusion is
 * no longer needed and package.json no longer carries it.
 *
 * The guard below stays: the exclusion lives in package.json's
 * `expo.autolinking` block, which is static JSON that cannot read an
 * environment variable - so if anyone ever reintroduces it, this turns a
 * silent "production shipped without ads" into a build that stops and says
 * why.
 */
function isDemoBuild() {
  return process.env.EXPO_PUBLIC_DEMO_MODE === 'true';
}

function isAdMobExcludedFromAutolinking() {
  return (packageJson.expo?.autolinking?.exclude ?? []).includes(ADMOB_MODULE);
}

/**
 * True when this build intends to serve the BUNDLED catalog rather than the
 * backend - the offline showcase, or a mock-data build for UI work.
 */
function usesBundledCatalog() {
  return (
    process.env.EXPO_PUBLIC_DEMO_MODE === 'true' ||
    process.env.EXPO_PUBLIC_USE_MOCK_DATA === 'true'
  );
}

/**
 * Refuses a build that asked for the bundled catalog while the media it is
 * made of is not on disk.
 *
 * `metro.config.js` resolves the bundled-media `require`s to an empty module
 * when those gitignored directories are absent. That is what lets a PRODUCTION
 * build compile at all (before it, `expo export --platform android` failed on
 * a clean checkout with "Unable to resolve module
 * ../../assets/videos/pewaris-ep-1.mp4") and what keeps ~62 MB of demo clips
 * out of a release APK. But the same leniency, applied to a build that
 * actually intends to PLAY those clips, would produce a demo APK whose every
 * item resolves to an empty URI and renders "Video unavailable" - a build that
 * installs fine and shows nothing.
 *
 * So the leniency is scoped here: absent media is fine for a build that reads
 * its catalog from the backend, and a hard, explained stop for one that does
 * not. Regenerate the clips (see the ffmpeg command in the demo commit
 * message) or drop the flag.
 */
function assertBundledCatalogMediaPresent() {
  if (!usesBundledCatalog()) {
    return;
  }

  const missingDirectories = BUNDLED_DEMO_MEDIA_DIRECTORIES.filter(
    (relativePath) => !fs.existsSync(path.join(__dirname, relativePath))
  );

  if (missingDirectories.length === 0) {
    return;
  }

  throw new Error(
    'This build sets EXPO_PUBLIC_DEMO_MODE=true or EXPO_PUBLIC_USE_MOCK_DATA=true, so it ' +
      'serves the bundled catalog instead of the backend - but the media that catalog is ' +
      `made of is missing: ${missingDirectories.join(', ')}. Those directories are ` +
      'gitignored (~62 MB of binaries; regenerate them with the ffmpeg command in the demo ' +
      'commit message). Building anyway would produce an app whose every bundled item ' +
      'resolves to an empty URI and shows "Video unavailable". For a PRODUCTION build, ' +
      'unset both flags instead: a production build reads its catalog from ' +
      'EXPO_PUBLIC_API_BASE_URL and needs none of this media.'
  );
}

/**
 * Adds the Google Sign-In config plugin only when this machine/build has an
 * iOS URL scheme to give it.
 *
 * The plugin THROWS without an `iosUrlScheme` (its own `validateOptions`),
 * and with no options at all it switches to its Firebase path and expects
 * `google-services.json` / `GoogleService-Info.plist` - neither of which
 * this repository ships or should. Listing it unconditionally would
 * therefore break `expo prebuild` for every checkout that has no Google
 * project yet, which is all of them today.
 *
 * Skipping it is safe and bounded: on Android the native module autolinks
 * and takes its web client ID at runtime, so Google sign-in still works
 * there. Only iOS needs this scheme registered, so only iOS is affected,
 * and the warning below says exactly that instead of failing silently.
 */
function withGoogleSignIn(config) {
  // Static access, matching the rule `expo/no-dynamic-env-var` enforces in
  // src/: the constant above exists for the message, not for the lookup.
  const iosUrlScheme = process.env.EXPO_PUBLIC_GOOGLE_IOS_URL_SCHEME;

  if (!iosUrlScheme) {
    console.warn(
      `[app.config] ${GOOGLE_IOS_URL_SCHEME_ENV_KEY} is not set, so the ` +
        `${GOOGLE_SIGN_IN_MODULE} config plugin is not applied. Android Google ` +
        'sign-in still works (the native module autolinks and reads ' +
        'EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID at runtime); iOS will not, until this ' +
        'is set to the reversed iOS client ID and the app is prebuilt again. ' +
        'See .env.example.'
    );

    return config;
  }

  return {
    ...config,
    plugins: [...(config.plugins ?? []), [GOOGLE_SIGN_IN_MODULE, { iosUrlScheme }]],
  };
}

module.exports = ({ config }) => {
  assertBundledCatalogMediaPresent();

  if (!isDemoBuild()) {
    if (isAdMobExcludedFromAutolinking()) {
      throw new Error(
        `This branch excludes ${ADMOB_MODULE} from autolinking so the offline demo build can ` +
          'compile. A production build made from it would ship with no ads and report nothing. ' +
          `Before building for production: remove the "expo.autolinking.exclude" entry from ` +
          'package.json and fix the play-services-ads / Kotlin version conflict that made it ' +
          'necessary.'
      );
    }

    return withGoogleSignIn(config);
  }

  // Says so on every build, so an APK that reached an external device with a
  // fake login and bundled clips cannot be one nobody noticed was configured
  // that way. The demo/production difference is otherwise invisible in the
  // build output until the app is installed and opened.
  console.warn(
    '[app.config] EXPO_PUBLIC_DEMO_MODE=true - building the OFFLINE SHOWCASE: login accepts ' +
      'ANY credentials locally, the catalog is bundled clips, and ads are off. This artifact ' +
      'is NOT a production build. See services/demo/demo-mode.ts.'
  );

  // Demo builds switch ads off and never mount the ads bridge, so the plugin's
  // manifest entries would point at a module that is not in the binary.
  return withGoogleSignIn({
    ...config,
    plugins: (config.plugins ?? []).filter((plugin) => {
      const name = Array.isArray(plugin) ? plugin[0] : plugin;

      return name !== ADMOB_MODULE;
    }),
  });
};
