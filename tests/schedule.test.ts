import { describe, expect, it } from "vitest";
import { chainTasks, dayRange, orderDayLabel, removeTask, resolveStarts, settle, spanDays, waitsOn, type SchedTask } from "@/lib/schedule";
import { IVF_EXAMPLE } from "@/lib/examples";

const tasks: SchedTask[] = [
  { key: "a", start_day: 0, duration_days: 3 },
  { key: "b", start_day: 0, duration_days: 2, rule: "after", ref: "a", lag: 0 },
  { key: "c", start_day: 0, duration_days: 4, rule: "after", ref: "b", lag: 2 },
  { key: "d", start_day: 0, duration_days: 1, rule: "with", ref: "b", lag: 1 },
];
const days = (list: SchedTask[]) => [...resolveStarts(list).values()];

describe("schedule", () => {
  it("works out start days from links", () => {
    const s = resolveStarts(tasks);
    expect([s.get("a"), s.get("b"), s.get("c"), s.get("d")]).toEqual([0, 3, 7, 4]);
    expect(spanDays(tasks)).toBe(11);
  });

  it("moves everything linked when a length changes", () => {
    const longer = tasks.map((t) => (t.key === "a" ? { ...t, duration_days: 5 } : t));
    expect(resolveStarts(longer).get("c")).toBe(9);
  });

  it("lets later work move up past a skipped task", () => {
    expect(resolveStarts(tasks, new Set(["b"])).get("c")).toBe(5);
  });

  it("survives a loop of links", () => {
    const loop: SchedTask[] = [
      { key: "x", start_day: 2, duration_days: 1, rule: "after", ref: "y" },
      { key: "y", start_day: 5, duration_days: 1, rule: "after", ref: "x" },
    ];
    expect(resolveStarts(loop).size).toBe(2);
    expect(waitsOn(loop, "x", "y")).toBe(true);
  });

  it("keeps the chain connected when a task is removed", () => {
    const { tasks: left, materials } = removeTask(tasks, [{ need_day: 0, ref: "b", offset: 1 }], "b");
    const s = resolveStarts(left);
    expect(s.get("c")).toBe(5); // follows "a" with the same gap
    expect(s.get("d")).toBe(4); // was beside "b": keeps its day
    expect(materials[0]).toMatchObject({ ref: null, need_day: 2 });
  });

  it("links hand-typed days without moving anything", () => {
    const fixed: SchedTask[] = settle(tasks, []).tasks.map((t) => ({ key: t.key, start_day: t.start_day, duration_days: t.duration_days }));
    const chained = chainTasks(fixed);
    expect(chained.filter((t) => t.ref).length).toBe(3);
    expect(days(chained)).toEqual(days(tasks));
  });

  it("places a material before the task that needs it", () => {
    expect(settle(tasks, [{ need_day: 0, ref: "c", offset: 2 }]).materials[0].need_day).toBe(5);
  });

  it("keeps the IVF example on its 45 days", () => {
    expect(IVF_EXAMPLE.tasks.map((t) => t.start_day)).toEqual([0, 1, 4, 6, 8, 10, 16, 18, 22, 24, 26, 28, 24, 34, 32, 40, 44]);
    expect(IVF_EXAMPLE.materials.map((m) => m.need_day)).toEqual([10, 6, 8, 16, 18, 20, 22, 24, 24, 26, 28, 34]);
    expect(spanDays(IVF_EXAMPLE.tasks)).toBe(45);
  });

  it("labels days the way people read them", () => {
    expect(dayRange(0, 1)).toBe("Day 1");
    expect(dayRange(4, 5)).toBe("Days 5–9");
    expect(orderDayLabel(-3)).toBe("order 3 days before day 1");
  });
});
