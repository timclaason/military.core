import type { Db } from './db.ts';
import { type Logger, Live } from './live.ts';
import { flagChanges } from './reviews.ts';

/**
 * Live editing rooms that also tell approvers when an approved item changes. Use this rather than `new Live()`
 * unless you handle `onChange` yourself.
 */
export function createLive(db: Db, log: Logger): Live {
  const live = new Live(db, log);
  live.onChange = (ids, by) => flagChanges(db, live, ids, by);
  return live;
}
