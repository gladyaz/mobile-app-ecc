import { Linking } from 'react-native';
import * as WebBrowser from 'expo-web-browser';

import { openExternalUrl } from '@/services/links/open-external-url';

// The factory's implementation survives between cases: the jest config sets
// `clearMocks` (which clears calls) and NOT `resetMocks` (which would strip the
// implementation). Cases that need a failure opt in with `mockRejectedValueOnce`.
jest.mock('expo-web-browser', () => ({
  openBrowserAsync: jest.fn(async () => ({ type: 'opened' })),
}));

const mockedOpenBrowserAsync = WebBrowser.openBrowserAsync as jest.MockedFunction<
  typeof WebBrowser.openBrowserAsync
>;

const URL_UNDER_TEST = 'https://example.com/delete-account';

let openURLSpy: jest.SpyInstance;

beforeEach(() => {
  openURLSpy = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
});

afterEach(() => {
  openURLSpy.mockRestore();
});

describe('openExternalUrl', () => {
  it('opens the in-app browser sheet and reports success', async () => {
    const wasOpened = await openExternalUrl(URL_UNDER_TEST);

    expect(wasOpened).toBe(true);
    expect(mockedOpenBrowserAsync).toHaveBeenCalledWith(URL_UNDER_TEST);
  });

  it('does not reach the system browser when the in-app sheet works', async () => {
    // The in-app sheet keeps the viewer inside the app; handing them to a
    // separate browser loses the session's place. A fallback that fired anyway
    // would open the page twice.
    await openExternalUrl(URL_UNDER_TEST);

    expect(openURLSpy).not.toHaveBeenCalled();
  });

  it('falls back to the system browser when the in-app sheet rejects', async () => {
    // `openBrowserAsync` rejects on a device with no browser exposing a Custom
    // Tabs service, or none matching the https VIEW intent. That is the case
    // this fallback exists for.
    mockedOpenBrowserAsync.mockRejectedValueOnce(new Error('No matching browser activity'));

    const wasOpened = await openExternalUrl(URL_UNDER_TEST);

    expect(wasOpened).toBe(true);
    expect(openURLSpy).toHaveBeenCalledWith(URL_UNDER_TEST);
  });

  it('reports failure - without throwing - when no browser accepts the URL', async () => {
    // The caller renders a message off this boolean. If it threw instead, the
    // press handler would reject unhandled and the row would look like it did
    // nothing, which is the dead end this helper exists to prevent.
    mockedOpenBrowserAsync.mockRejectedValueOnce(new Error('No matching browser activity'));
    openURLSpy.mockRejectedValueOnce(new Error('Could not open URL'));

    await expect(openExternalUrl(URL_UNDER_TEST)).resolves.toBe(false);
  });
});
