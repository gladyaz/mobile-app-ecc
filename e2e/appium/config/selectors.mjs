// Tiered element location.
//
// The point of the tiers is honesty. A test that quietly falls back to XPath
// still goes green, and the team never learns the screen is unautomatable.
// Here every control records the tier it actually resolved at, so a run that
// only succeeds via a fragile locator reports that as degraded instead of
// hiding it.
export const TIER = {
  ACCESSIBILITY_ID: { rank: 1, label: 'accessibility id', stability: 'stable' },
  RESOURCE_ID: { rank: 2, label: 'resource-id (RN testID)', stability: 'stable' },
  CLASS_INSTANCE: { rank: 3, label: 'class + instance', stability: 'FRAGILE - positional' },
  TEXT: { rank: 4, label: 'visible text', stability: 'FRAGILE - locale dependent' },
  XPATH: { rank: 5, label: 'xpath', stability: 'FRAGILE - last resort' },
};

/**
 * Login controls, best locator first.
 *
 * The accessibility-id / resource-id entries are what SHOULD match once
 * src/app/login.tsx carries testIDs (the rest of this repo already uses that
 * convention - see src/app/account-security.tsx). They are listed first so
 * that adding the testIDs upgrades the tier automatically, with no test edit.
 */
export const LOGIN_CONTROLS = [
  {
    name: 'Email input',
    candidates: [
      { tier: TIER.ACCESSIBILITY_ID, using: '~login-email-input' },
      { tier: TIER.RESOURCE_ID, using: 'android=new UiSelector().resourceId("login-email-input")' },
      { tier: TIER.CLASS_INSTANCE, using: 'android=new UiSelector().className("android.widget.EditText").instance(0)' },
    ],
  },
  {
    name: 'Password input',
    candidates: [
      { tier: TIER.ACCESSIBILITY_ID, using: '~login-password-input' },
      { tier: TIER.RESOURCE_ID, using: 'android=new UiSelector().resourceId("login-password-input")' },
      { tier: TIER.CLASS_INSTANCE, using: 'android=new UiSelector().className("android.widget.EditText").instance(1)' },
    ],
  },
  {
    name: 'Sign In button',
    candidates: [
      { tier: TIER.ACCESSIBILITY_ID, using: '~login-submit' },
      { tier: TIER.RESOURCE_ID, using: 'android=new UiSelector().resourceId("login-submit")' },
      // Locale-dependent: 'Login' (id), 'Log in' (en), '登录' (zh).
      { tier: TIER.TEXT, using: 'android=new UiSelector().textMatches("(?i)(login|log in|登录)")' },
    ],
  },
];

/** Tries each candidate in order; returns the first that resolves. */
export async function locateControl(driver, control, { timeoutMs = 8000 } = {}) {
  const attempts = [];

  for (const candidate of control.candidates) {
    try {
      const el = await driver.$(candidate.using);
      await el.waitForExist({ timeout: timeoutMs });
      return {
        name: control.name,
        found: true,
        tier: candidate.tier,
        selector: candidate.using,
        attempts,
      };
    } catch {
      attempts.push(candidate.using);
    }
  }

  return { name: control.name, found: false, tier: null, selector: null, attempts };
}
