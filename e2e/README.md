# Playwright Web E2E QA suite

Automated **browser** QA for the Short Drama Expo Web app. It exercises the
product behaviour that already exists; it does not redesign any of it.

```bash
npm run e2e            # Chromium, mobile-sized viewport + the @desktop layout pass
npm run e2e:ui         # interactive runner
npm run e2e:report     # open the last HTML report
npx playwright test --project=mobile-chromium e2e/specs/home.spec.ts
```

## What must be running

| Component | Where | Who starts it |
| --- | --- | --- |
| Expo Web app | `http://localhost:8082` | Playwright, **only if the port is free** |
| NestJS backend | `http://localhost:3000` | **You.** The suite never starts one. |

`playwright.config.ts` sets `reuseExistingServer: true`, so an Expo Web server
you already have on 8082 is reused rather than duplicated. When nothing is
listening, Playwright runs the project-native command from **this worktree**:

```
npx expo start --web --port 8082
```

The backend is deliberately outside that: starting a second instance against
the same database is exactly the kind of surprise a QA suite must not spring.
If `http://localhost:3000` is down, the specs fail fast with a message saying
so rather than silently asserting against an empty catalog.

### Local setup this worktree needs

* `.env` (gitignored) with at least `EXPO_PUBLIC_API_BASE_URL=http://localhost:3000`.
* `assets/videos/` and `assets/thumbnails/` present. They are gitignored
  (~62 MB of binaries) but `src/data/mock-drama-videos.ts` `require()`s them
  statically, so Metro cannot bundle without them. Copy or hard-link them from
  a worktree that has them.

## Safety

The suite is read-only against the backend, and that is **enforced, not just
promised**.

The suite's own helper (`e2e/support/backend.ts`) is `GET`-only. That alone
would not be enough: the specs drive the *real app*, and an authenticated app
writes as a real user does — `POST /videos/:id/like`,
`PUT /series/:id/progress` (flushed on pause/unmount) and
`POST /analytics/events` all fire without any test asking for them. So
`e2e/support/fixtures.ts` installs a **read-only backend guard**: every
non-`GET` request to the backend is intercepted at the browser's network layer
and answered locally, never reaching the server. Each blocked call is recorded
and attached to the test report, so a run is auditable rather than silently
muted. The app treats all three writes as best-effort (awaited in a
`try`/`catch`, body never read), so blocking them changes nothing on screen.

Two deliberate exceptions:

* `POST /auth/login` and `POST /auth/refresh` pass through — a synthetic QA
  login is in scope, and there is no other way to obtain a real access token.
* `POST /auth/register` is **always blocked**, answered locally with the
  backend's own "already registered" code. The app falls through from login to
  register on `INVALID_CREDENTIALS`, so this makes account creation
  structurally impossible rather than merely unlikely. The happy-path login
  specs still require a **pre-existing** synthetic QA account and skip without
  one.

Also:

* The login failure state is produced by **fault injection** in the browser
  (Playwright route fulfilment), never by attacking a real account.
* No R2/Worker writes, no Midtrans traffic, no deploy, no destructive Admin
  behaviour.

The one thing a login unavoidably does write is the refresh-token record the
backend issues for the session — inherent to authenticating at all, and the
reason the account should be a disposable synthetic QA one.

`e2e/specs/safety.spec.ts` tests the guard itself: that writes are answered
locally, that registration is refused, that reads still pass through, and that
every blocked call is recorded. The signed-out specs never attempt a write, so
without it the guard's blocking path would ship untested.

## Credentials

Playback authorization (`GET /videos/:id/playback`) and the entitlement
endpoint are authenticated, so a signed-out browser genuinely cannot play
anything. Supply a pre-existing QA account through the environment or the
gitignored `.env`:

```
E2E_QA_EMAIL=...
E2E_QA_PASSWORD=...
```

Without them, `login.spec.ts`'s happy path and all of `playback.spec.ts` skip
with a stated reason. Everything else still runs, including
`playback-gate.spec.ts`, which asserts the signed-out gate itself.

**The suite logs in exactly three times per full run, on purpose.** The
backend rate limits `POST /auth/login` to **5 per 60s per IP**
(`LOGIN_RATE_LIMIT`) — a real security control, not something QA gets to
relax. Signing in per test blew that budget immediately: nine playback tests
produced nine logins and everything from the sixth on got a 429 and never
reached a tab route. So `globalSetup` authenticates once and saves the
browser session to `playwright/.auth/qa-session.json` (gitignored — it holds
real tokens), and `playback.spec.ts` replays it via `storageState`.
`login.spec.ts` still signs in through the UI twice, because proving a human
can sign in is its entire purpose.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `E2E_BASE_URL` | `http://localhost:8082` | Web app under test |
| `E2E_API_BASE_URL` | `EXPO_PUBLIC_API_BASE_URL`, else `http://localhost:3000` | backend the assertions are derived from |
| `E2E_QA_EMAIL` / `E2E_QA_PASSWORD` | unset | pre-existing synthetic QA account |
| `E2E_REQUIRE_HLS_QA_FIXTURE` | `false` | make the temporary 11R fixture check mandatory |
| `E2E_HLS_QA_FIXTURE_TITLE` | `11R QA HLS Sample` | title of that fixture |

## Selector strategy

1. `testID` — react-native-web emits it as `data-testid`.
2. Accessible role + name — `accessibilityRole` → `role`,
   `accessibilityLabel` → `aria-label`.
3. User-visible copy, for screens carrying neither.

**No CSS class selectors.** react-native-web generates hashed atomic class
names (`css-146c3p1`) that change with any style edit.

**No arbitrary sleeps, with exactly one documented exception.** Every wait is
a Playwright web-first assertion except the hold window in
`playback.spec.ts`'s "the idle auto-clear is suppressed on Web" test:
proving a timer did *not* fire requires letting its window elapse. That wait
is derived from the app's own `AUTO_CLEAR_DISPLAY_DELAY_MS`, not a guessed
number.

## Timeouts

Playwright's defaults are left alone (30 s per test, 5 s per assertion). The one
genuinely slow step — first paint of a Metro-served SPA — is handled by
`globalSetup` warming the bundle once, plus `APP_BOOT_TIMEOUT_MS` applied to the
single "the app booted" assertion. Nothing else is inflated, so a real slowdown
still fails.

## Tags

| Tag | Meaning |
| --- | --- |
| `@smoke` | the shortest run that still says the build is alive |
| `@desktop` | cheap gross-layout pass at 1280×800; excluded from the mobile project |
| `@hls-fixture` | the temporary 11R sample; self-skips once teardown removes it |

## Console / network guard

`e2e/support/fixtures.ts` fails any otherwise-passing test that produced a
`pageerror`, a `console.error`, or a failed **critical** backend request.
Nothing is ignored in bulk:

* The `console.error` allow-list has **exactly one entry**, and it is not an
  app message: Chromium's own
  `Failed to load resource: the server responded with a status of NNN`. That
  is a duplicate of a signal the `response`/`requestfailed` handlers already
  evaluate with a per-endpoint policy, so ignoring the console echo loses
  nothing — while keeping it would make every deliberate negative-path test
  unassertable. **Nothing the app logs is allow-listed.** A full pass produced
  no app-authored `console.error` at all; the react-native-web deprecation
  notices (`shadow*`, `textShadow*`, `props.pointerEvents`) and the app's own
  `[DramaFeedItem] Unable to play video … authorization failed` are all
  `console.warn`.
* For **backend-origin** requests: 4xx on `/videos/:id/playback`,
  `/videos/:id/stream`, `/users/me/entitlement` and `/auth/*` is the
  documented signed-out behaviour and is allowed; 5xx, transport failures and
  any 4xx on a catalog endpoint (`/videos/feed`, `/series`, `/series/:id`)
  always fail the run.
* For **non-backend** origins — remote assets and the Metro host itself —
  failures are attached to the report as non-fatal rather than failing the
  run. Presigned R2 covers can expire mid-run and the app has a bounded
  recovery path for exactly that. **Known gap:** this also means a 5xx on a
  non-backend asset is not fatal.

A spec that deliberately provokes an error opts in explicitly with
`diagnostics.allowApiProblem(pattern, reason)`.

## App findings this suite surfaced (not test defects)

Recorded here because the specs deliberately assert *current* behaviour rather
than encoding a wish, so neither of these shows up as a red run.

1. **Clear display leaves faded chrome in the Web accessibility tree.**
   `drama-feed-item.tsx` hides the title overlay, episode cluster and action
   rail with `opacity: 0` plus `accessibilityElementsHidden` /
   `importantForAccessibility`. react-native-web implements neither prop, so
   on Web those controls stay focusable and announced while invisible. (The
   play/pause button and the overflow kebab genuinely unmount, so they are
   unaffected.) RNW needs `aria-hidden` here.
   `playback.spec.ts` asserts each half the way it actually behaves.

2. **The playback-gate hint copy misdiagnoses the auth case.** A signed-out
   viewer sees *"Video unavailable / Check the local media server
   connection."* when the real cause is a 401 from
   `GET /videos/:id/playback`. `playback-gate.spec.ts` asserts the title and
   deliberately does **not** assert the hint, rather than making a misleading
   diagnosis a passing requirement.

3. **`accessibilityState` never reaches the DOM on react-native-web 0.21.**
   Measured on two controls: the Playback Settings speed buttons carry
   `accessibilityState={{ selected }}` and render with **no `aria-selected`**;
   the Clear Display row is a `role="switch"` with
   `accessibilityState={{ checked }}` and renders with **no `aria-checked`**.
   A switch announced without its state is a real Web accessibility defect —
   RNW expects the modern `aria-*` props here. The specs assert the *effect*
   instead (the media element's `playbackRate`; the chrome actually
   clearing), so they test the product rather than a missing attribute.

4. **Post-login navigation does not reach Profile on Web.** `login.tsx` calls
   `router.replace('/profile')`, but the app lands on `/` (Home) — confirmed
   by trace, with the tab bar reporting Home selected, while
   `POST /auth/login` returned 200 and every authenticated follow-up call
   succeeded. The session is fine; only the destination is wrong.

5. **A signed-in deep link or reload of `/profile` bounces to `/`.** Cold
   `goto('/profile')` and `reload()` both land on Home **while
   authenticated**. The same cold loads of `/profile`, `/saved` and
   `/rewards` **while signed out** restore correctly, so this is specific to
   the authenticated path. A signed-in user who bookmarks or refreshes
   Profile loses their place. `login.spec.ts` asserts session persistence by
   reopening the tab, which is what a person would do.

Findings 4 and 5 are Web-only observations. Whether the native builds behave
the same way is **unverified and remains device QA** — no product navigation
was changed to make a test pass.

## Why Web playback uses a synthetic media source

The backend **cannot** serve playable media to any browser. Two independent
blockers, both measured rather than inferred from an error string:

1. **`Cross-Origin-Resource-Policy: same-origin`** on every backend response
   (helmet defaults, a frozen decision in the backend's own `main.ts`). A
   `<video>` element issues a **no-cors** media request, so Chromium refuses
   it with `ERR_BLOCKED_BY_RESPONSE.NotSameOrigin`.
   **This is not a hostname problem.** Probed directly from a page on
   `http://localhost:8082`, both
   `http://macbook-pro-gladyaz.local:3000/videos/…/stream` **and**
   `http://localhost:3000/config/ads` are blocked identically — a different
   port is a different origin. Repointing `PUBLIC_BASE_URL` at `localhost`
   would change the hostname in the URL and nothing else.
2. **`requiresAuthHeader: true`** on the playback authorization response,
   while `expo-video`'s web player does `video.setAttribute('src', uri)` and
   ignores `headers` entirely. An HTML media element cannot send an
   `Authorization` header at all, so even with CORP relaxed the stream would
   answer 401.

Neither is fixable from the test side, and neither backend nor product source
is in scope to change. So `e2e/support/media.ts` answers the media request
**in the browser** with a local clip — the same class of synthetic QA
behaviour the suite already uses for the login-failure path. No backend is
contacted and nothing is mutated.

**What that buys and what it does not.** With a playable source the app's
playback *control surface* becomes testable in a browser: play/pause, clear
display, the overflow sheet, speed selection (asserted through the media
element's real `playbackRate`), and the fullscreen control's presence. It
proves **nothing** about the real streaming path — that the backend's own
media can be fetched and decoded by a browser is exactly what blockers 1 and
2 say it cannot be, and it stays device QA.

### `PUBLIC_BASE_URL` and physical-device QA

The backend runs with `PUBLIC_BASE_URL=http://MacBook-Pro-Gladyaz.local:3000`,
which is why browser-facing stream URLs carry that hostname. **That value is
correct and must stay as it is**: a physical iPhone on the LAN can resolve the
`.local` name and cannot resolve `localhost`. Changing it to
`http://localhost:3000` would make device QA unreachable while — per the
probe above — not fixing Web playback at all. Nothing about the backend
configuration was changed by this work, and no backend restart is required.

## This suite is a browser, not a phone

It emulates a mobile-sized **viewport**. It does not emulate device hardware,
and the following stay **physical-device QA**:

* iOS/Android touch-responder behaviour — pinch-to-clear-display, fling paging
  and the responder negotiation with the feed's `FlatList`.
* AVPlayer / ExoPlayer decode, buffering, HLS rendition switching, audio
  session and background/foreground playback.
* Native fullscreen presentation, orientation locking, `autoExitOnRotate`.
* Seek restoration after a real on-device auth refresh.
* AdMob interstitial presentation. `web-boot.spec.ts` proves only that the
  native module is **absent from the web bundle**; that the web presenter
  resolves to a hold is a unit-test contract
  (`interstitial-adapter.web.test.ts`), not a browser-run result.
* Splash screen, safe-area insets on notched hardware, and OS text-size
  scaling.
* **VoiceOver / TalkBack**, and with them the assistive-tech suppression of
  auto-clear. `use-assistive-tech-enabled.ts` always reports "no screen
  reader" on react-native-web, so the `!isAssistiveTechEnabled` term of the
  auto-clear predicate is inert in Chromium.
* **Pinch suspension of the idle countdown**, and the `onResponderReject`
  latch reset — a documented bug class (a stuck latch disabling auto-clear for
  a whole episode) that no browser run can reach.
* **The iOS-only deferred fullscreen path** — the sheet's
  `onDismiss`-then-present sequence is a materially different code path from
  the branch Chromium runs.
* **`useFeedPagingGuard`'s momentum correction** — `onMomentumScrollEnd` /
  `disableIntervalMomentum` and the interrupted-gesture chain have no
  Chromium analogue.
* **Watch-progress persistence and its native teardown path** — the
  `flushProgress` catch for a released native shared object, and the
  `PUT /series/:id/progress` write itself (which the read-only guard blocks
  here by design).
* **The idle auto-clear itself — the whole feature.** The app gates the
  passive countdown on `!isAssistiveTechEnabled`, and react-native-web's
  `AccessibilityInfo.isScreenReaderEnabled()` is literally
  `resolve(true)` unconditionally — the web platform cannot tell whether a
  screen reader is present, so it assumes one always is. The safeguard
  therefore holds permanently in a browser and the timer never starts
  (verified: chrome still up after 12s against a 3s delay, with the player
  confirmed playing). The Web suite asserts the *inverse* — that the chrome
  survives the delay window — and the auto-hide behaviour itself is
  device-only.
* **Real media streaming from the backend**, for the two reasons in "Why Web
  playback uses a synthetic media source" above.
