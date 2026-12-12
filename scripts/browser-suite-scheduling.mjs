// Fix membership using the same static order everywhere. History can differ between machines.
const SLOWEST_FIRST = ['exit-edit-scroll', 'click-caret', 'ai-note-tags', 'core', 'sorted-tabs',
  'delete-warning', 'list-edges', 'editable-embeds'];
const RUN_ALONE = ['input-target'];

export function slicePlan(known, selected, shard, scores) {
  for (const suite of [...SLOWEST_FIRST, ...RUN_ALONE]) {
    if (!known.includes(suite)) throw new Error(`SLOWEST_FIRST or RUN_ALONE names an unknown suite: ${suite}`);
  }
  const ordered = [...SLOWEST_FIRST.filter(suite => selected.includes(suite)),
    ...selected.filter(suite => !SLOWEST_FIRST.includes(suite))];
  const slice = ordered.filter((_suite, position) => position % shard.count === shard.index - 1);
  const priority = suite => scores.has(suite) ? scores.get(suite) : 0;
  const parallel = slice.filter(suite => !RUN_ALONE.includes(suite));
  parallel.sort((left, right) => priority(right) - priority(left));
  return {parallel, alone: slice.filter(suite => RUN_ALONE.includes(suite))};
}

// Slots already running finish and retain their evidence. Both phases share the stop decision.
export async function runPlan(plan, workerCount, failFast, createSlot, onResult) {
  const results = [];
  const notRun = [];
  let stopped = false;
  async function phase(suites, count) {
    const waiting = [...suites];
    async function worker() {
      const slot = createSlot();
      try {
        while (!stopped && waiting.length > 0) {
          const result = await slot.run(waiting.shift());
          if (failFast && !result.passed) stopped = true;
          results.push(result);
          onResult(result, results.length);
        }
      } finally {
        await slot.close();
      }
    }
    if (!stopped) await Promise.all(Array.from({length: Math.min(count, suites.length)}, worker));
    notRun.push(...waiting);
  }
  await phase(plan.parallel, workerCount);
  await phase(plan.alone, 1);
  return {results, notRun};
}
