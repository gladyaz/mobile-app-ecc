# Red Panda Drama — iOS release readiness

The iOS counterpart to [release-readiness-android.md](./release-readiness-android.md).
It records what this repository is configured to build for App Store / TestFlight,
what still has to happen outside it, and what would get a build rejected.

Everything below is **public configuration** — bundle identifier, OAuth *client*
ids, AdMob app and unit ids, published URLs. Every one of them ships inside the
binary by design and is readable by anyone who unpacks it. No secret, key, token
or credential belongs in this file, and none is in it.

Verify with:

```bash
npm run release:preflight:ios
```

---

## 1. App identity

| Item | Value | Where it lives |
|---|---|---|
| Bundle identifier | `com.spark.redpanda` | `app.json` → `ios.bundleIdentifier` |
| Display name | `Red Panda Drama` | `app.json` → `expo.name` → `CFBundleDisplayName` |
| Marketing version | `1.0.0` | `app.json` → `expo.version` → `CFBundleShortVersionString` |
| Build number | `1` | `app.json` → `ios.buildNumber` → `CFBundleVersion` |
| Device family | iPhone only | `app.json` → `ios.supportsTablet: false` → `TARGETED_DEVICE_FAMILY = 1` |
| Deployment target | iOS 16.4 | Expo SDK 57 default (`ios/Podfile`, `IPHONEOS_DEPLOYMENT_TARGET`) |
| Export compliance | declared, no prompt | `app.json` → `ios.infoPlist.ITSAppUsesNonExemptEncryption: false` |
| URL scheme | `mobileappecc` | `app.json` → `expo.scheme` |

> **`expo.name` is shared with Android.** Changing it to `Red Panda Drama`
> renamed the Android launcher label too, and renamed the generated Xcode
> project from `mobileappecc` to `RedPandaDrama`. The next Play upload will
> carry the new label. That is intended — the App Store Connect record and the
> Play listing should agree — but it is not an iOS-only change.

### `ios/` is generated, never committed

`.gitignore:56` ignores `/ios`. The native project is regenerated from
`app.json` + `app.config.js`:

```bash
npx expo prebuild --platform ios --clean
```

**Set `EXPO_PUBLIC_GOOGLE_IOS_URL_SCHEME` before prebuilding.** It is read at
build time, not runtime; setting it afterwards changes nothing until the next
prebuild. A stale `ios/` from before the identity was settled (bundle id
`com.anonymous.mobile-app-ecc`, no Google Sign-In pods) was deleted as part of
this slice — do not restore one, regenerate it.

---

## 2. Sign in with Apple — **NOT YET IMPLEMENTED**

**Status: NOT IMPLEMENTED. Nothing in this repository does Apple sign-in.**

Enabling the capability on the Apple App ID does not change the binary. There is
no `expo-apple-authentication` dependency, no Apple button, no identity-token or
nonce handling, and `ios.entitlements` resolves to `{}` — the generated
`RedPandaDrama.entitlements` is an empty dict, with no
`com.apple.developer.applesignin`. `src/types/auth.ts` lists
`['email', 'google', 'whatsapp']` and no `apple`. The backend has no
`POST /auth/apple` (see [api-contract.md](./api-contract.md)).

**Is it required?** Guideline 4.8 requires an equivalent privacy-preserving
option only when a third-party login sets up the *primary* account. This app
also ships its own email/password account system (`POST /auth/register`,
`src/app/register.tsx`), which normally satisfies that. So Sign in with Apple is
a **product decision, not a hard blocker** — as long as email/password
registration stays visible and Google is not the only path.

**If it is added later, one thing must be solved first.** Every Sign in with
Apple account is passwordless, and a passwordless account cannot complete in-app
deletion (§6). Today that is covered by a link to the web deletion page. With
Apple sign-in shipped, 100% of those users would land on that fallback, and
guideline 5.1.1(v) scrutiny goes up accordingly. Build the verified-provider
reauthentication flow on the backend before, or alongside, Apple sign-in.

---

## 3. Google Sign-In on iOS

The client code was already cross-platform; this slice supplied the missing iOS
configuration.

| Key | Read at | Value |
|---|---|---|
| `EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID` | runtime | the existing web client — unchanged, still required |
| `EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID` | runtime | `402639381803-v92j4mb3akubk2jcglruai8hj93foru1.apps.googleusercontent.com` |
| `EXPO_PUBLIC_GOOGLE_IOS_URL_SCHEME` | **build** | `com.googleusercontent.apps.402639381803-v92j4mb3akubk2jcglruai8hj93foru1` |

**The backend needs no change.** `@react-native-google-signin` calls
`requestIdToken(webClientId)`, so the ID token's `aud` is the **web** client on
iOS exactly as on Android, and the existing `GOOGLE_OAUTH_CLIENT_IDS` allowlist
already accepts it. The iOS client appears only as `azp`. Adding the iOS client
to the backend allowlist is neither needed nor harmful.

**No SHA-1 anywhere.** An iOS OAuth client binds by bundle identifier alone, so
the Play App Signing fingerprint trap in
[play-store-v1-owner-checklist.md](./play-store-v1-owner-checklist.md) §5 has no
iOS equivalent.

**The failure mode the preflight exists to stop:** the login button's visibility
is gated on the *web* client id alone
(`src/services/auth/provider-availability.ts`). A build with the web id and
without the iOS pair renders a button whose native sheet cannot complete. Set
all three, or none.

Verified in the generated project — `Info.plist` → `CFBundleURLTypes`:

```
com.googleusercontent.apps.402639381803-v92j4mb3akubk2jcglruai8hj93foru1
```

---

## 4. AdMob on iOS

| Key | Value |
|---|---|
| `EXPO_PUBLIC_ADMOB_IOS_APP_ID` | `ca-app-pub-1667435731286936~5051068508` |
| `EXPO_PUBLIC_ADMOB_INTERSTITIAL_AD_UNIT_IOS` | `ca-app-pub-1667435731286936/8551329811` |

These are **different ids from the Android pair** — AdMob issues one app per
platform. `app.config.js` substitutes the app id into the
`react-native-google-mobile-ads` plugin, which writes it to `Info.plist` as
`GADApplicationIdentifier`; `src/services/ads/interstitial-adapter.ts` already
branches on `Platform.OS === 'ios'` for the unit id.

**The sample-id path is closed.** `app.json` still carries Google's sample ids as
a committed default — it has to, because the native SDK's init provider crashes
on launch on an empty app id — but `npm run release:preflight:ios` blocks on the
sample publisher prefix in both the environment *and* the resolved config, so it
cannot reach a store artifact quietly.

Verified in the generated project — `Info.plist`:

```xml
<key>GADApplicationIdentifier</key>
<string>ca-app-pub-1667435731286936~5051068508</string>
```

### UMP consent — done externally

The European and US-state consent messages have been updated in the AdMob
console to include the iOS app. That is the external half; the client half
(`src/services/ads/consent-gate.ts`) was already complete and platform-neutral:
`requestInfoUpdate` → `loadAndShowConsentFormIfRequired` → `MobileAds().initialize()`,
single-flight, failing closed, with a persistent privacy-options row in Profile
wherever Google reports `privacyOptionsRequirementStatus: REQUIRED`.

### ATT / IDFA — deliberately NOT enabled

**V1 decision: AdMob operates without App Tracking Transparency.**

- `expo-tracking-transparency` is **not** installed.
- No `NSUserTrackingUsageDescription` — verified absent from the generated
  `Info.plist`.
- No `SKAdNetworkItems` — verified absent.
- Consequence: iOS returns a zeroed IDFA, and AdMob serves **non-personalized /
  limited** ads. Ads still request and render normally; only personalization and
  attribution are degraded.

This is a **revenue** trade-off, not a compliance one. Not requesting ATT is
never a rejection reason. The rejection reason would be declaring tracking in the
App Store Connect privacy label *without* an ATT prompt — so the label must
declare **no tracking** while this stays true.

---

## 5. Production API and networking

| Key | Value |
|---|---|
| `EXPO_PUBLIC_API_BASE_URL` | `https://api.redpandadrama.online` |

- HTTPS only. `ios.infoPlist` declares **no** `NSAppTransportSecurity` override,
  so ATS defaults apply and cleartext is denied.
- `plugins/with-lan-cleartext-demo.js` is `withAndroidManifest`-only. It has no
  iOS counterpart and cannot open a cleartext exemption on this platform.
- There is no localhost or LAN fallback in `src/`; a missing base URL throws
  `ApiError MISSING_BASE_URL` and every screen shows its error state. It fails
  closed.
- The preflight blocks a non-HTTPS, localhost, `10.0.2.2`, or RFC-1918 host.

---

## 6. Legal, support and account deletion

| Key | Value |
|---|---|
| `EXPO_PUBLIC_PRIVACY_POLICY_URL` | `https://redpandadrama.online/privacy` |
| `EXPO_PUBLIC_ACCOUNT_DELETION_URL` | `https://redpandadrama.online/delete-account` |
| `EXPO_PUBLIC_SUPPORT_URL` | `https://redpandadrama.online/support` |
| `EXPO_PUBLIC_TERMS_URL` | optional — Apple falls back to the standard EULA |

Each renders a Profile row only when its URL is a valid absolute `https` URL
(`src/constants/legal.ts`). A missing page produces **no row**, never a dead tap.

### Account deletion, and exactly what it does

| Account type | In-app path |
|---|---|
| Email + password | **Full in-app deletion.** Password-gated, irreversible confirmation dialog, `POST /users/me/deletion`, local purge, sign-out. Unchanged by this slice. |
| Google (passwordless) | **In-app *request*.** Data & Privacy shows "Ajukan Penghapusan Akun", which opens the published deletion page. |

The passwordless branch used to be prose telling the viewer to find an email
address on the privacy policy page. It is now a real control, and the copy is
deliberately honest: it says the request is completed on the web page, because
that is what happens. The backend cannot do better yet —
[api-contract.md](./api-contract.md) records that self-delete for a passwordless
account "needs a verified-provider reauthentication flow, which does not exist".

**That backend flow is the real fix**, and it is the one prerequisite for Sign in
with Apple (§2).

---

## 7. Build path — EAS

`eas.json` provides three profiles:

| Profile | iOS | Android |
|---|---|---|
| `development` | simulator build, dev client | APK |
| `preview` | device build, internal distribution | APK |
| `production` | `distribution: store`, `ios.autoIncrement: "buildNumber"` | app bundle |

**Why EAS rather than Xcode Archive:** `/ios` is gitignored and regenerated on
every prebuild, and `plugins/with-android-release-signing.js` already exists
because signing has to survive regeneration. EAS matches that model and manages
the distribution certificate and provisioning profile — including regenerating
the profile if the `applesignin` entitlement is ever added. An Xcode archive
works too, but leaves signing to be re-applied by hand after each prebuild.

**`appVersionSource: "local"`** keeps `app.json` the source of truth, so
`android.versionCode` stays exactly where `check-release-android.js` reads it.
`autoIncrement` is scoped to `production.ios` only — **Android versioning is
untouched.**

**`production.env`** pins `EXPO_PUBLIC_DEMO_MODE`, `USE_MOCK_DATA`,
`INCLUDE_QA_FIXTURES` and `WHATSAPP_AUTH_ENABLED` to `"false"` so a production
build cannot inherit a stray flag. No project-specific id is in `eas.json`;
supply those as EAS environment variables.

Run:

```bash
npm run release:preflight:ios          # must pass first
npx eas-cli build --profile production --platform ios
```

`eas-cli` is intentionally not a dependency — use `npx eas-cli`.

---

## 8. Remaining external setup

1. **EAS project** — `npx eas-cli init` links the project and writes
   `extra.eas.projectId` into `app.json`. **Not run here**: it mutates a tracked
   file and requires an Expo account login. Run it before the first build.
2. **Apple Developer** — distribution certificate and an App Store provisioning
   profile for `com.spark.redpanda`. EAS can create and store both.
3. **App Store Connect** — privacy nutrition label (account data: email + user
   id; identifiers; usage data; third-party advertising via AdMob — **declare no
   tracking**, see §4), age rating, Indonesian metadata and screenshots, and a
   demo account plus review notes.
4. **Review notes** — state plainly that premium episodes unlock via earned
   Rewards points, not purchase. There is no IAP and no external checkout
   anywhere in `src/`.
5. **`eas submit`** — needs the App Store Connect app id, Apple team id, and an
   API key. `eas.json` has an empty `submit.production`; EAS prompts for these.
6. **Content licensing** — have documentation ready for the drama catalog
   (guideline 5.2.1). Reviewers request it for video apps.

---

## 9. Remaining blockers

### Before TestFlight

- [ ] **App icon is still the Expo scaffold.** `assets/expo.icon` composes
      Expo's own symbol over a blueprint grid — the icon every new Expo project
      starts with. `assets/images/icon.png` (Android) is the same artwork. The
      preflight reports this as a **warning**, not a blocker, because a
      placeholder icon still installs and runs — but it is the single most
      certain rejection this repository currently carries, and it cannot be
      fixed after upload without a new build.
- [ ] Run `npx eas-cli init` (§8.1).
- [ ] Supply the production environment (§3–§6) as EAS environment variables and
      confirm `npm run release:preflight:ios` reports no blockers.

### Before App Review

- [ ] Complete the privacy nutrition label, declaring **no tracking** while ATT
      stays disabled (§4).
- [ ] Physical-device QA: portrait ↔ landscape fullscreen video, HLS playback,
      interstitial open/close, Google sign-in end to end, and account deletion
      for **both** account types (§6).
- [ ] Verify every SF Symbol used by `expo-symbols` (11 call sites) resolves at
      iOS 16.4.
- [ ] Content-licensing documentation ready (§8.6).

### Verified already done

- Bundle identifier, display name, build number, export compliance — all
  confirmed in the generated `Info.plist`.
- Google reversed-client URL scheme present in `CFBundleURLTypes`.
- Real AdMob iOS app id in `GADApplicationIdentifier` (not the sample).
- **No** permission usage-description strings of any kind — the app touches no
  camera, microphone, photo library, location, contacts, Bluetooth, Face ID or
  notification API. Adding one would invite a 5.1.1 rejection for an
  unjustified prompt.
- **No** `com.anonymous.*` remnants; no stale development team in the project.
- `ios.entitlements` is empty — Sign in with Apple is **not** generated (§2).
- `PrivacyInfo.xcprivacy` is produced by the CocoaPods step, which a
  `--no-install` prebuild skips. An EAS build runs `pod install`, so it is
  generated there; `expo-modules-autolinking` writes the required-reason API
  declarations, and GoogleMobileAds / UserMessagingPlatform ship their own
  manifests inside their xcframeworks.
- Refresh tokens are already excluded from iCloud backup —
  `RNCAsyncStorage.mm` defaults `RCTAsyncStorageExcludeFromBackup` to true, so
  the Android `allowBackup: false` guard needs no iOS counterpart.
