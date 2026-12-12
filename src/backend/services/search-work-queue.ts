/**
 * One promise chain per search in the worker process (autobyteus-789): a chat send, a turn end, a run end and a Stop
 * of one search run one after another, never interleaved, so each sees the writes of the one before. A failed step does
 * not stop the chain. Like the run monitor's map, the chains live as long as the worker (design: Principle 16
 * deviation); a chain is dropped when its last step settles.
 */
const tails = new Map<string, Promise<unknown>>();

export const runInSearchQueue = <T>(searchId: string, step: () => Promise<T>): Promise<T> => {
  const previous = tails.get(searchId) ?? Promise.resolve();
  const result = previous.then(step, step);
  const tail = result.then(() => undefined, () => undefined);
  tails.set(searchId, tail);
  void tail.then(() => {
    if (tails.get(searchId) === tail) tails.delete(searchId);
  });
  return result;
};
