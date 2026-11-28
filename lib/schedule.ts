// How a plan's days are worked out. Offsets count from 0 (the project's first day); people see
// offset + 1 as "Day N". A task starts on a set day, after another task ends, or a number of days
// after another one starts, so nobody adds days up: change one length and linked work moves with it.

export type StartRule = "day" | "after" | "with";

export interface SchedTask {
  key: string;
  start_day: number;
  duration_days: number;
  /** Unset means "day": start_day is typed in by hand. */
  rule?: StartRule;
  /** The task this one follows, when the rule is "after" or "with". */
  ref?: string | null;
  /** Days of gap after the other task ends ("after"), or days later than it starts ("with"). */
  lag?: number;
}

export interface SchedMaterial {
  need_day: number;
  /** The task this is needed for; unset means need_day is typed in by hand. */
  ref?: string | null;
  /** How many days before that task starts it must be on site. */
  offset?: number;
}

export function isLinked(t: SchedTask): boolean {
  return !!t.ref && (t.rule === "after" || t.rule === "with");
}

/** True when `key` is reached by following the links up from `from`. */
export function waitsOn(tasks: SchedTask[], from: string, key: string): boolean {
  const byKey = new Map(tasks.map((t) => [t.key, t]));
  const seen = new Set<string>();
  let at = byKey.get(from);
  while (at && isLinked(at) && !seen.has(at.key)) {
    if (at.ref === key) return true;
    seen.add(at.key);
    at = byKey.get(at.ref!);
  }
  return false;
}

/** Start offset of every task. Tasks in `skip` take no time, so what follows them moves up. */
export function resolveStarts(tasks: SchedTask[], skip: ReadonlySet<string> = new Set()): Map<string, number> {
  const byKey = new Map(tasks.map((t) => [t.key, t]));
  const out = new Map<string, number>();
  const startOf = (t: SchedTask, path: Set<string>): number => {
    const known = out.get(t.key);
    if (known !== undefined) return known;
    const ref = isLinked(t) ? byKey.get(t.ref!) : undefined;
    let start = t.start_day;
    // A loop of links can't be scheduled: the task that closes it keeps its stored day.
    if (ref && ref.key !== t.key && !path.has(ref.key)) {
      const base = startOf(ref, new Set([...path, t.key]));
      const length = t.rule === "after" && !skip.has(ref.key) ? ref.duration_days : 0;
      start = base + length + (t.lag ?? 0);
    }
    start = Math.max(0, Math.round(start));
    out.set(t.key, start);
    return start;
  };
  for (const t of tasks) startOf(t, new Set());
  return out;
}

/** Write the worked-out days back onto tasks and materials. */
export function settle<T extends SchedTask, M extends SchedMaterial>(tasks: T[], materials: M[], skip?: ReadonlySet<string>): { tasks: T[]; materials: M[] } {
  const starts = resolveStarts(tasks, skip);
  return {
    tasks: tasks.map((t) => ({ ...t, start_day: starts.get(t.key)! })),
    materials: materials.map((m) => (m.ref && starts.has(m.ref) ? { ...m, need_day: Math.max(0, starts.get(m.ref)! - (m.offset ?? 0)) } : m)),
  };
}

/** Remove a task and re-point whatever followed it, so the chain stays connected. */
export function removeTask<T extends SchedTask, M extends SchedMaterial>(tasks: T[], materials: M[], key: string): { tasks: T[]; materials: M[] } {
  const gone = tasks.find((t) => t.key === key);
  if (!gone) return { tasks, materials };
  const before = settle(tasks, materials);
  const dayOf = new Map(before.tasks.map((t) => [t.key, t.start_day]));
  return {
    tasks: tasks.filter((t) => t.key !== key).map((t) => {
      if (t.ref !== key || !isLinked(t)) return t;
      if (t.rule === "after" && isLinked(gone) && gone.ref !== t.key) {
        return { ...t, rule: gone.rule, ref: gone.ref, lag: (gone.lag ?? 0) + (t.lag ?? 0) };
      }
      return { ...t, rule: "day" as const, ref: null, lag: 0, start_day: dayOf.get(t.key)! };
    }),
    materials: before.materials.map((m) => (m.ref === key ? { ...m, ref: null, offset: 0 } : m)),
  };
}

/**
 * Turn hand-typed days into links without moving anything: each task follows an earlier one that
 * ends the day before it (or starts with it), else the one above it with the right gap.
 */
export function chainTasks<T extends SchedTask>(tasks: T[]): T[] {
  const starts = resolveStarts(tasks);
  const start = (t: T) => starts.get(t.key)!;
  const out = [...tasks];
  for (let i = 1; i < out.length; i++) {
    const t = out[i];
    if (isLinked(t)) continue;
    const earlier = out.slice(0, i).reverse().filter((p) => !waitsOn(out, p.key, t.key));
    const link = (rule: StartRule, p: T, lag: number): T => ({ ...t, rule, ref: p.key, lag, start_day: start(t) });
    const follows = earlier.find((p) => start(p) + p.duration_days === start(t));
    const together = earlier.find((p) => start(p) === start(t));
    const prev = earlier.find((p) => start(p) < start(t));
    if (follows) out[i] = link("after", follows, 0);
    else if (together) out[i] = link("with", together, 0);
    else if (prev) {
      const gap = start(t) - (start(prev) + prev.duration_days);
      out[i] = gap > 0 ? link("after", prev, gap) : link("with", prev, start(t) - start(prev));
    }
  }
  return out;
}

/** How many days the plan needs, from day 1 to the end of the last task. */
export function spanDays(tasks: SchedTask[], skip?: ReadonlySet<string>): number {
  const starts = resolveStarts(tasks, skip);
  return Math.max(0, ...tasks.filter((t) => !skip?.has(t.key)).map((t) => starts.get(t.key)! + t.duration_days));
}

/** "Day 5" or "Days 5–9" for a start offset and a length. */
export function dayRange(start: number, days: number): string {
  return days > 1 ? `Days ${start + 1}–${start + days}` : `Day ${start + 1}`;
}

/** When an order must go in, as a project day; negative offsets fall before the project starts. */
export function orderDayLabel(offset: number): string {
  if (offset >= 0) return `order by day ${offset + 1}`;
  return `order ${-offset} ${offset === -1 ? "day" : "days"} before day 1`;
}

/** Tie each hand-dated material to the task it most likely serves: the first one starting on or within a week after its day. */
export function linkMaterials<M extends SchedMaterial>(tasks: SchedTask[], materials: M[]): M[] {
  const starts = resolveStarts(tasks);
  return materials.map((m) => {
    if (m.ref) return m;
    const next = tasks.map((t) => ({ t, gap: starts.get(t.key)! - m.need_day })).filter((x) => x.gap >= 0 && x.gap <= 7).sort((a, b) => a.gap - b.gap)[0];
    return next ? { ...m, ref: next.t.key, offset: next.gap } : m;
  });
}
