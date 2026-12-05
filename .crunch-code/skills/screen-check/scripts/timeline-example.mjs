// An example for timeline.mjs --scenario: copy it to your scratch folder and change it.
// Time 0 (the first frame at --start) is when this function returns, so return right when the effect starts.
// Do the same steps on both sides: the frames are only comparable when the scenario is the same.
export default async function ({ waitFor, sleep, prompt }) {
  // wait for the page to draw what the effect needs (the arena is the canvas #arena)
  await waitFor('canvas#arena');
  await sleep(300);
  // start the effect: a prompt to the mock model (it thinks, writes and uses tools)
  await prompt('make a test file');
}
