// Failure boundary for the smoke scripts.
//
// Without this, a perfectly expected condition - no phone plugged in - surfaces
// as an unhandled ESM rejection and a 30-line node stack, burying the one
// sentence that tells you what to do about it.
export async function runSmoke(name, body) {
  try {
    await body();
  } catch (err) {
    console.error(`\n${name} FAILED`);
    console.error(err?.message ?? err);
    if (process.env.QA_DEBUG === '1' && err?.stack) console.error(`\n${err.stack}`);
    else console.error('\n(set QA_DEBUG=1 for the full stack trace)');
    process.exit(1);
  }
}
