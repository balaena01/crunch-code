// An example for scenario.mjs --check: copy it to your scratch folder and change the checks.
// E(js) runs js in the page and returns its value (a promise is awaited). ok(cond, what) prints ✓/✗ and counts failures.
export default async function ({ E, sid, sleep, ok }) {
  ok((await E(`location.hash`)) === `#${sid}`, 'the page shows the session');
  const rows = await E(`document.querySelectorAll('#queue-list .ql-row').length`);
  ok(typeof rows === 'number', `queued rows on the screen: ${rows}`);
  await sleep(200);
}
