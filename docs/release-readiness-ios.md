# Red Panda Drama — iOS release readiness

> **Handover note:** this was written on the older iOS branch line. In the
> consolidated branch `expo.name` stays `Red Panda` (Android label), and the iOS
> display name comes from `ios.infoPlist.CFBundleDisplayName`. Account deletion
> lives in `src/features/account-deletion/`; an account with no usable proof is
> pointed at support, not at a web-page button. Support links are read by
> `src/constants/support.ts` and shown on the Help screen. Where the text below
> says otherwise, this note wins.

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

## 2. Sign in with Apple — **IMPLEMENTED**

**Status: implemented end to end, and verified against a generated build.**

The generated `ios/RedPandaDrama/RedPandaDrama.entitlements` now contains:

```xml
<key>com.apple.developer.applesignin</key>
<array><string>Default</string></array>
```

Two switches in `app.json` produce it, and they fail differently, so
`scripts/check-release-ios.js` blocks on **both**:

| Switch | What it does | How it fails if missing |
|---|---|---|
| `ios.usesAppleSignIn: true` | emits the entitlement | loud — the sheet fails at runtime on a real device |
| `expo-apple-authentication` plugin | links the native module | silent — `isAvailableAsync()` is false, the button is hidden, the app ships with Google and no Apple equivalent |

### The flow

1. **`services/auth/apple-nonce.ts`** generates a cryptographically random
   32-byte raw nonce (`expo-crypto`'s CSPRNG) and SHA-256s it.
2. **`services/auth/apple-sign-in.ts`** passes the **hash** to Apple as
   `signInAsync({ nonce })` and keeps the **raw** value. Apple echoes the hash
   verbatim into the token's `nonce` claim.
3. The app sends the identity token **and the raw nonce** to
   `POST /auth/apple`.
4. The backend re-hashes the raw nonce and requires it to equal the signed
   claim (`validateAppleClaims`).

The hash is what crosses Apple; the raw value never does. A captured token is
therefore committed to a preimage the attacker does not hold, so it cannot be
replayed against a different attempt — or against an account deletion (§6).

`expo-apple-authentication` passes `nonce` straight through and hashes nothing
itself, so **double-hashing on either side is the failure mode to watch for**.
It produces a generic `INVALID_APPLE_TOKEN` with no client-side clue, which is
why both sides pin the digest against the same published SHA-256 vectors
(`apple-nonce.test.ts`, `apple-id-token.util.spec.ts`).

### Backend verification

`POST /auth/apple` verifies the token against Apple's published JWKS
(`https://appleid.apple.com/auth/keys`), RS256 pinned to a single-value
allowlist, `iss` exact-matched to `https://appleid.apple.com`, `aud` exact-matched
against `APPLE_OAUTH_CLIENT_IDS` (the **bundle id** for a native flow, not a
console client id), expiry with 60s skew, a non-empty `sub`, and the nonce
binding. Signature first, claims second — so the nonce is a replay defense, not
a guessing surface.

**No Apple client secret is required or accepted.** Verifying an identity token
needs only Apple's public keys and the bundle id. The `.p8` key and the
`client_secret` JWT built from it belong solely to the authorization-code
exchange, which this backend deliberately never performs.

### Name and email

- **Name** arrives only on the *first* authorization, in the native credential,
  never in the token. It is therefore client-supplied, and is confined to
  becoming `User.displayName` at account creation. It never becomes
  `providerSubject`, never reaches the collision check, and linking ignores it
  outright so it cannot rename an existing account.
- **Email** may be an Apple Private Relay alias, and may be absent on a repeat
  sign-in. It is read from the **verified token only** — the request DTO has
  deliberately no `email` field, because accepting one would let a caller
  influence the account-collision check.
- **A repeat sign-in cannot blank either value**, and that is structural rather
  than defensive: a returning identity takes the existing-identity branch, which
  writes nothing to the `User` row. Only account creation writes them, and it
  runs once.

### Account collision

A brand-new Apple identity whose *verified* email matches an existing account is
refused with `AUTH_ACCOUNT_LINK_REQUIRED` — nothing created, nothing linked, no
session. The recovery path is to sign in the existing way and link Apple from
Account Security. **Accounts never merge on a matching address.**

This is rarer for Apple than for Google: a Private Relay address is unique per
person per app team and collides with nothing. A viewer who hits it genuinely
has two accounts.

### Platform scope

The **button** is iOS-only (`expo-apple-authentication` supports no other
platform), gated by a synchronous platform check plus Apple's own async
`isAvailableAsync()`, so a device on too old an iOS is never offered it. The
**identity** is rendered on every platform: an account that linked Apple on an
iPhone still sees that method in Account Security on Android, correctly counted
by the unlink guard.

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

**Provider-aware reauthentication is implemented.** `POST /users/me/deletion`
takes a `method` discriminator and verifies a proof appropriate to the identity.
A valid access token remains necessary and is never sufficient; `confirmDeletion`
is an intent flag, not a credential.

| Account type | In-app path |
|---|---|
| Email + password | **Full in-app deletion**, password-gated. Unchanged. |
| Google (passwordless) | **Full in-app deletion.** Re-authenticates with a fresh Google ID token, bound to this account's own Google `sub`. |
| Apple (passwordless) | **Full in-app deletion.** Re-authenticates with a fresh, **nonce-bound** Apple identity token, bound to this account's own Apple `sub`. |
| Multi-provider | Any linked method. The screen shows a picker when more than one is available. |
| No verifiable method | **Web page fallback**, which is now the only route to it. |

The screen asks `GET /users/me/deletion/methods` rather than inferring from the
identity list, because only the server knows whether a provider is currently
enabled. An empty list is a truthful, reachable answer — a Google-only account on
a server with Google auth off genuinely has no usable proof — and that is the one
case that still lands on the published web page.

**The proof is bound to the caller.** A validly-signed provider token proves
control of *some* provider account; it says nothing about which Red Panda account
may be deleted. The verified `sub` is compared against this account's own
`AuthIdentity.providerSubject`, and a mismatch is
`ACCOUNT_DELETION_PROOF_MISMATCH` — deliberately distinct from
`INVALID_APPLE_TOKEN`/`INVALID_GOOGLE_TOKEN`, because nothing is wrong with the
credential, it is simply the wrong one.

**The Apple proof is the strongest of the three.** Its nonce means a token
harvested from an ordinary sign-in — even a recent one for the right account —
cannot be replayed to authorize an irreversible deletion. The Google path has no
equivalent and relies on the token's short lifetime instead.

**Consent comes before authentication.** The irreversibility dialog is shown
first; the provider sheet runs only after it is confirmed. A cancelled sheet
aborts the deletion, which is the safe direction.

WhatsApp deletion exists on the backend but has no UI here, because this build
does not offer WhatsApp login at all (the deployed server answers every WhatsApp
route with 503). Such an account falls through to the web page rather than to a
form that cannot work.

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
   **The App ID must have the Sign in with Apple capability enabled**, and the
   provisioning profile must be regenerated *after* enabling it: the binary now
   claims `com.apple.developer.applesignin`, and a profile that does not grant
   it fails code signing. (Reported as already enabled; re-confirm before the
   first build, since the profile predates the entitlement.)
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
7. **Backend environment** — the deployed API needs `APPLE_AUTH_ENABLED=true`
   and `APPLE_OAUTH_CLIENT_IDS=com.spark.redpanda`. Both fail closed: with the
   flag off the server binds an inert verifier and answers
   `503 APPLE_AUTH_DISABLED`, and `env.validation.ts` refuses to boot when the
   flag is on with no audience configured. Neither is a secret — the bundle id
   ships in every binary — and no Apple private key is involved.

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
- [ ] Turn Apple auth on in the deployed backend (§8.7). Until then the button
      renders and every press ends in `503 APPLE_AUTH_DISABLED` — and, worse,
      any Apple account created before the flag was set would have no deletion
      path, which `v1-account-deletion-coverage.ts` treats as a release
      blocker.

### Before App Review

- [ ] Complete the privacy nutrition label, declaring **no tracking** while ATT
      stays disabled (§4).
- [ ] Physical-device QA: portrait ↔ landscape fullscreen video, HLS playback,
      interstitial open/close, Google **and Apple** sign-in end to end, and
      account deletion for **all three** account types — password, Google-only
      and Apple-only (§6). Sign in with Apple cannot be exercised on a
      simulator against a real App ID, so this one needs hardware.
- [ ] Apple sign-in **first vs. repeat** authorization on the same device: the
      first returns a name and email, every later one returns neither. Confirm
      the profile name and email survive the second sign-in (§2).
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
- **Sign in with Apple entitlement generated and verified** — a clean
  `npx expo prebuild --platform ios --clean` writes
  `com.apple.developer.applesignin` (`Default`) into
  `ios/RedPandaDrama/RedPandaDrama.entitlements` (§2).
- `PrivacyInfo.xcprivacy` is produced by the CocoaPods step, which a
  `--no-install` prebuild skips. An EAS build runs `pod install`, so it is
  generated there; `expo-modules-autolinking` writes the required-reason API
  declarations, and GoogleMobileAds / UserMessagingPlatform ship their own
  manifests inside their xcframeworks.
- Refresh tokens are already excluded from iCloud backup —
  `RNCAsyncStorage.mm` defaults `RCTAsyncStorageExcludeFromBackup` to true, so
  the Android `allowBackup: false` guard needs no iOS counterpart.
