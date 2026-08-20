# Appium native QA — Android foundation

One-physical-device Appium foundation for the Short Drama app. This is the
**smoke foundation**, not the full native E2E suite.

Stack (all current, no Appium 1 legacy):

| Piece | Version | Scope |
|---|---|---|
| Appium server | 3.6.0 | project devDependency |
| UiAutomator2 driver | 8.4.0 | project-local `APPIUM_HOME` |
| WebdriverIO client | 9.31.1 | project devDependency |

Nothing is installed machine-globally. Drivers live in `.appium-home/` at the
repo root, so `appium driver install` here can never break an unrelated Appium
setup on this machine.

The server listens on `http://127.0.0.1:4723/`. Appium 2+/3 serves the W3C
endpoints at the **root path** — there is no `/wd/hub`.

## Prerequisites

- **One physical Android phone** over USB with USB debugging approved.
  Emulators are rejected on purpose (`requireSinglePhysicalDevice`).
- **Android SDK** — auto-detected at `~/Library/Android/sdk`.
- **JDK** — a system JDK if you have one, otherwise the JetBrains Runtime
  bundled with Android Studio is used automatically. No global JDK install is
  required.
- **The local backend** running on port 3000.

All of this is resolved by `config/qa-env.sh`, which every script sources. It
exists so the suite does not depend on whatever happens to be in someone's
`~/.zshrc`.

## Setup

```bash
cp e2e/appium/config/env.e2e.example .env.e2e   # then edit it
npm run qa:appium:doctor        # expect: 0 required fixes
npm run qa:appium:devices       # serial / model / Android version
npm run qa:appium:backend       # proves the PHONE reaches the backend
npm run qa:appium:install-app   # builds + installs from THIS worktree
npm run qa:appium:bundler       # Metro - REQUIRED, leave running
npm run qa:appium:server        # Appium - leave running in its own terminal
npm run qa:appium:smoke         # smoke 0 then smoke 1
```

`qa:appium:backend` deliberately does **not** use `adb reverse`. Tunnelling
over USB would make an unreachable LAN look healthy — which is precisely the
failure the check exists to catch. It reports the strongest probe it could
actually run (HTTP > TCP > ICMP) rather than claiming more than it proved.

## Build contract

The phone is real hardware on the LAN, so the backend must be addressed by a
LAN-reachable host. `10.0.2.2` is the Android **emulator** loopback alias and
is refused by `install-app.sh`.

```
EXPO_PUBLIC_API_BASE_URL=http://MacBook-Pro-Gladyaz.local:3000
EXPO_PUBLIC_USE_MOCK_DATA=false
EXPO_PUBLIC_HLS_PLAYBACK_ENABLED=true
EXPO_PUBLIC_INCLUDE_QA_FIXTURES=false
```

`EXPO_PUBLIC_DEMO_MODE=true` is refused: it strips the ads module and swaps in
offline demo auth, so it is not the app we want to smoke.

## Metro is required, and it carries the env contract

The debug APK contains no bundled JS (verified: no `index.android.bundle` in
the archive), so the app fetches its bundle from Metro at every cold start.
Without `qa:appium:bundler` running, the app installs and launches but renders
a blank surface - and a smoke would report "login screen not reached" for what
is really a missing bundler.

That also moves where the QA env contract has to be applied. `EXPO_PUBLIC_*`
values are inlined by **Metro when it builds the bundle**, not baked into the
APK. Starting Metro without them produced an app that rendered
`EXPO_PUBLIC_API_BASE_URL is not set.` - i.e. a "passing" smoke against an app
with no backend at all. `config/qa-build-env.sh` is therefore shared by the
installer and the bundler so both apply the identical contract.

`bundler.sh` sets `adb reverse` for Metro's port only. The backend stays on the
LAN on purpose - tunnelling it over USB would hide exactly the failures
`verify-backend.sh` exists to catch.

## Deep linking to a route

Use **three** slashes: `mobileappecc:///login`.

In `mobileappecc://login` the URI parser reads `login` as the *authority* and
leaves the path empty, so expo-router matches nothing and the app silently
stays on whatever tab it was showing. That failure is indistinguishable from a
missing login screen, and it cost a full debugging cycle. `scheme:///login`
leaves the authority empty and hands the router the `/login` path it expects.

## Build provenance

Every worktree of this repo builds `com.anonymous.mobileappecc`, so "the
package is installed" says nothing about *which* build is on the phone — a
stale APK from another branch installs over the top and looks identical to
adb.

`qa:appium:install-app` therefore writes `artifacts/installed-build.json`
recording the worktree path, git SHA, branch, device serial, and the package's
`lastUpdateTime`. Before either smoke runs, `resolveTargets()` re-checks all of
it and **refuses to run** if the build cannot be attributed to this checkout —
including the case where the APK was replaced after the stamp was written.

Override with `QA_ALLOW_UNVERIFIED_BUILD=1` only when you accept that the
results do not describe this checkout.

## The smokes

**Smoke 0 — `smoke/session.smoke.mjs`.** Creates a session with *no app*,
reads session info, deletes it. Proves the Appium/UiAutomator2/USB stack works
before any product code is involved, so infrastructure failures can never be
misread as app bugs.

**Smoke 1 — `smoke/launch.smoke.mjs`.** Launches the app, checks it is still
foregrounded 2.5s later (startup-crash check), deep-links to `/login`, and
**locates** the email input, password input, and Sign In button. It writes
`artifacts/login-selector-audit.json` and `artifacts/login-page-source.xml`.

It navigates by deep link rather than by tapping through the UI: no
coordinates, and no dependency on the home screen's layout.

## Missing login semantics (action required)

`src/app/login.tsx` carries **no `testID` and no `accessibilityLabel`** on any
of the three login controls. This is a gap, not a house style — the repo uses
`testID` in 95 places, and `src/app/account-security.tsx` is structurally
identical to the login form (same `styles.input`, same `secureTextEntry`, same
`Pressable` + `primaryButton`) yet has `current-password-input`,
`new-password-input`, and `change-password-submit`.

Measured on device (Xiaomi 25078RA3EY, Android 15) - every one of the three
controls reports `resource-id: null` and an empty `content-desc`:

| Control | Locator actually used | `text` | Stability |
|---|---|---|---|
| Email input | `className("android.widget.EditText").instance(0)` | `nama@email.com` | **Fragile** - positional; breaks if a field is added or reordered |
| Password input | `className("android.widget.EditText").instance(1)` | `••••••••` | **Fragile** - positional |
| Sign In button | `textMatches("(?i)(login\|log in\|登录)")` | `Login` | **Fragile** - locale dependent; the app ships id/en/zh |

Smoke 1 therefore reports `PASS (DEGRADED)` and names all three, rather than
going quietly green.

One partial mitigation is available without touching product source: the
password field reports `password="true"`, so
`className("android.widget.EditText").password(true)` is attribute-based
rather than positional. It is not wired in here because it still is not a
stable identity - it only distinguishes the two inputs from each other.

The recommended fix is three attributes, matching the existing convention:

```diff
   <TextInput
     autoCapitalize="none"
     keyboardType="email-address"
     onChangeText={setEmail}
+    testID="login-email-input"
```
```diff
   <TextInput
     onChangeText={setPassword}
     secureTextEntry
+    testID="login-password-input"
```
```diff
   <Pressable
     accessibilityRole="button"
     disabled={isSubmitting}
+    testID="login-submit"
```

`config/selectors.mjs` already lists those IDs as the **first** candidate for
each control, so adding them upgrades the locators automatically — no test
change needed. Until then Smoke 1 reports `PASS (DEGRADED)` and names every
control that resolved only via a fragile locator, rather than going quietly
green.

## Login smoke — prepared, not executed

**The app auto-registers.** `login.hint` reads *"Any valid email and any
password — an account is created if you do not have one."* Submitting the form
with anything other than a known-good account therefore **creates a real
account** as a side effect.

So this foundation locates the login controls but never types into them or
submits. When a login smoke is added it must use a **pre-existing** QA account
from `.env.e2e` (`E2E_QA_EMAIL` / `E2E_QA_PASSWORD`, gitignored, never
hardcoded, never logged), and must never be used to "test the form" with
deliberately invalid credentials.

## What this foundation does NOT prove

- Nothing about **Release** builds — the smoke installs a debug build.
- Nothing about **iOS** — the `xcuitest` driver is not installed.
- Nothing about login **succeeding**, session persistence, or any authenticated
  screen.
- Nothing about playback, HLS, ads, payments, or rewards.
- Nothing about **UI correctness** — it checks that elements can be *found*,
  never how they look.
- Nothing about **stability over time** — it is a single pass, not a suite.

## No image recognition

The Appium images plugin, OCR, and classifier plugins are **not** installed and
are not needed: every control here is reachable semantically (and will be
cleanly reachable once the three testIDs land). Image matching should only ever
be considered for something genuinely unaddressable in the accessibility tree.
