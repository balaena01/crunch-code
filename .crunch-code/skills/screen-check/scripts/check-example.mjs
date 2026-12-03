// An example for dom-compare.mjs --check: copy it to your scratch folder and change it.
// Return plain values; dom-compare prints each one as "before → after".
// Here: does the LOG keep its place after the user scrolls up and presses keys in the input?
export default async function ({ E, scroll, key, type, sleep, waitFor, sid }) {
  const top = () => E(`document.getElementById('transcript').scrollTop`);
  const out = {};
  // wait for what you read: a value read before the page has drawn it differs by timing, not by the change
  if (sid) await waitFor('#transcript > *');
  await sleep(500);
  out.session = sid ? 'opened' : 'none';
  out.logRows = await E(`document.getElementById('transcript').children.length`);
  out.scrollable = await E(`(() => { const e = document.getElementById('transcript'); return e.scrollHeight > e.clientHeight; })()`);
  await scroll('#transcript', 0);
  out.topAfterScrollUp = await top();
  await type('abc', '#input');
  await key('Enter', '#input');
  await sleep(300);
  out.topAfterTyping = await top();
  out.inputText = await E(`document.getElementById('input').value`);
  out.sendDisabled = await E(`document.getElementById('btn-send').disabled`);
  return out;
}
