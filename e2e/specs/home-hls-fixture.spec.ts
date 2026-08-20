import { gotoTabbedRoute } from '../support/app';
import { getFeed, selectUserFacingFeed } from '../support/backend';
import { HLS_QA_FIXTURE_TITLE, REQUIRE_HLS_QA_FIXTURE } from '../support/env';
import { expect, test } from '../support/fixtures';

/**
 * TEMPORARY, and deliberately self-retiring.
 *
 * The slice-11R HLS sample ("11R QA HLS Sample") currently reaches Home only
 * because the backend classifies it `contentKind: "drama"` for the duration
 * of local 11R QA. Once 11R teardown reclassifies it as `qa_fixture` or
 * removes the row, the app is SUPPOSED to stop showing it - so a test that
 * asserted its presence unconditionally would fail forever for the wrong
 * reason.
 *
 * This spec therefore reads the live feed first and skips itself once the row
 * is gone. Set E2E_REQUIRE_HLS_QA_FIXTURE=true while 11R QA is still running
 * to turn that skip back into a failure.
 */
test.describe('temporary 11R HLS QA fixture @hls-fixture', () => {
  test('the 11R HLS sample is visible on Home while it is classified as drama', async ({
    page,
    request,
  }) => {
    const userFacing = selectUserFacingFeed(await getFeed(request));
    const sample = userFacing.find((video) => video.title === HLS_QA_FIXTURE_TITLE);

    if (!sample) {
      const message =
        `"${HLS_QA_FIXTURE_TITLE}" is no longer served as a user-facing (contentKind: "drama") ` +
        'row. That is the expected end state after 11R teardown.';

      if (REQUIRE_HLS_QA_FIXTURE) {
        throw new Error(
          `${message} E2E_REQUIRE_HLS_QA_FIXTURE=true says it should still be present.`
        );
      }

      test.skip(true, message);
      return;
    }

    await gotoTabbedRoute(page, '/');

    await expect(page.getByText(sample.title, { exact: true }).first()).toBeVisible();
    // Exact: a substring match for "EP 1" also matches "EP 10".
    await expect(
      page.getByText(`EP ${sample.episodeNumber}`, { exact: true }).first()
    ).toBeVisible();
  });
});
