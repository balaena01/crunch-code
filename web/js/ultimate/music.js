import { initMusic } from '../music.js';

// The room owns its panel and needle. Leaving the room detaches only
// the panel. The page keeps the same media element and its pending play.
export function createMusic({ ui, sfx, recordKey, signal }) {
  return initMusic(sfx).attach({ ui, recordKey, signal });
}
