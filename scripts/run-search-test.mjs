// Collect each suite's temporary data and browser profiles under a single disposable folder.
import { featureWorld } from './lib/feature-world.mjs';

const file = process.argv[2];
if (!['search-web-test.mjs', 'search-acp-permissions-test.mjs', 'search-gm-registration-test.mjs'].includes(file)) {
  throw new Error('Expected a Search test filename');
}
const { world, cleanup } = featureWorld('search-suite');
process.env.CRUNCH_SCRATCH = world;
try {
  await import('./' + file);
} finally {
  await cleanup();
}
