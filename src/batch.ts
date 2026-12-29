import path from "node:path";

export type Outcome<R> = { result: R } | { error: unknown };

/**
 * Runs `work` for every item, up to `limit` at once, and calls `done` for
 * each in the items' order: a later item that finishes first waits its turn.
 * Items with the same `group` never run together and keep their order.
 * After an error `isFatal` says yes to, nothing new is started; what already
 * runs is finished and reported, then the error is thrown.
 */
export async function runInOrder<T, R>(
  items: T[],
  options: {
    limit: number;
    group: (item: T) => string;
    work: (item: T, index: number) => Promise<R>;
    done: (outcome: Outcome<R>, item: T, index: number) => void;
    isFatal: (error: unknown) => boolean;
  },
): Promise<void> {
  const groups = items.map(options.group);
  const waiting = items.map((_, index) => index);
  const running = new Map<number, Promise<void>>();
  const outcomes = new Map<number, Outcome<R>>();
  let reported = 0;
  let fatal: { index: number; error: unknown } | undefined;

  const start = (index: number) => {
    const job = options.work(items[index], index).then(
      (result): Outcome<R> => ({ result }),
      (error: unknown): Outcome<R> => ({ error }),
    );
    running.set(
      index,
      job.then((outcome) => {
        running.delete(index);
        outcomes.set(index, outcome);
        if ("error" in outcome && options.isFatal(outcome.error) && (!fatal || index < fatal.index)) fatal = { index, error: outcome.error };
      }),
    );
  };

  for (;;) {
    for (let at = 0; !fatal && at < waiting.length && running.size < options.limit; ) {
      const index = waiting[at];
      // Held back by one that runs, or by an earlier one that is held back itself.
      const held = [...running.keys(), ...waiting.slice(0, at)].some((other) => groups[other] === groups[index]);
      if (held) at += 1;
      else {
        waiting.splice(at, 1);
        start(index);
      }
    }
    if (running.size === 0) break;
    await Promise.race(running.values());
    // While something runs, the first one without an outcome holds back the rest.
    for (; outcomes.has(reported); reported += 1) report(reported);
  }
  // After a fatal error some were never started: report what did finish.
  for (; reported < items.length; reported += 1) if (outcomes.has(reported)) report(reported);
  if (fatal) throw fatal.error;

  function report(index: number) {
    const outcome = outcomes.get(index)!;
    if (!("error" in outcome && options.isFatal(outcome.error))) options.done(outcome, items[index], index);
  }
}

/**
 * Files that may end up under the same name. Aktar adds " 2" when a name is
 * taken, but it asks the storage, which can't know about a file still on its
 * way. Extensions are left out: photos may be converted to another format.
 */
export function nameGroup(file: string): string {
  let name = path.parse(file).name.normalize("NFC").toLowerCase();
  while (/ \d+$/.test(name)) name = name.replace(/ \d+$/, "");
  return name;
}
