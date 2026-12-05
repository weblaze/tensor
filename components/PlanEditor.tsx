"use client";
// A template's tasks and materials, edited as a chain: each task starts on day 1, after another task
// ends, or alongside one. VeriHO works out every day, so nobody counts from day 1 by hand.
import { useMemo } from "react";
import type { PlanMaterial, PlanTask } from "@/lib/planner";
import { chainTasks, dayRange, isLinked, orderDayLabel, removeTask, resolveStarts, spanDays, waitsOn, type StartRule } from "@/lib/schedule";
import type { ZoneLabels } from "@/lib/templateConfig";
import { Icon } from "./Icon";

export interface PlanValue { tasks: PlanTask[]; materials: PlanMaterial[] }

let n = 0;
const newKey = (p: string) => `new-${p}-${Date.now().toString(36)}-${(n++).toString(36)}`;

function NumberBox({ value, onChange, min = 0, label, width = 64 }: { value: number; onChange: (n: number) => void; min?: number; label: string; width?: number }) {
  return (
    <input
      className="tn-input plan__num"
      type="number"
      inputMode="numeric"
      min={min}
      value={value}
      aria-label={label}
      title={label}
      style={{ width }}
      onChange={(e) => onChange(Math.max(min, Math.round(Number(e.target.value) || 0)))}
    />
  );
}

export function PlanEditor({ value, onChange, phases, trades, zones, usualDays, show = "both" }: {
  value: PlanValue;
  onChange: (v: PlanValue) => void;
  phases: string[];
  trades: string[];
  zones: ZoneLabels;
  usualDays?: number;
  show?: "tasks" | "materials" | "both";
}) {
  const { tasks, materials } = value;
  const starts = useMemo(() => resolveStarts(tasks), [tasks]);
  const span = Math.max(1, spanDays(tasks), usualDays ?? 0);
  const byKey = useMemo(() => new Map(tasks.map((t) => [t.key, t])), [tasks]);
  const number = useMemo(() => new Map(tasks.map((t, i) => [t.key, i + 1])), [tasks]);
  const phaseList = [...new Set([...phases, ...tasks.map((t) => t.phase)])];
  const tradeList = (own: string) => [...new Set([...trades, own])];

  const setTasks = (next: PlanTask[]) => onChange({ tasks: next, materials });
  const upTask = (key: string, p: Partial<PlanTask>) => setTasks(tasks.map((t) => (t.key === key ? { ...t, ...p } : t)));
  const upMat = (key: string, p: Partial<PlanMaterial>) => onChange({ tasks, materials: materials.map((m) => (m.key === key ? { ...m, ...p } : m)) });
  const name = (key: string | null | undefined) => {
    const t = key ? byKey.get(key) : undefined;
    return t ? `${number.get(t.key)}. ${t.title || "Untitled task"}` : "";
  };

  function addTask(phase: string) {
    // A new task follows the last one in its phase (or the last one before it), so it lands where expected.
    const inPhase = tasks.filter((t) => t.phase === phase);
    const before = inPhase[inPhase.length - 1] ?? [...tasks].filter((t) => phaseList.indexOf(t.phase) < phaseList.indexOf(phase)).pop();
    const task: PlanTask = {
      key: newKey("t"), phase, title: "", trade: before?.trade ?? trades[0] ?? "Civil", zone: before?.zone ?? "general",
      start_day: 0, duration_days: 1, rule: before ? "after" : "day", ref: before?.key ?? null, lag: 0, source: "template",
    };
    const at = before ? tasks.indexOf(before) + 1 : tasks.length;
    setTasks([...tasks.slice(0, at), task, ...tasks.slice(at)]);
    requestAnimationFrame(() => document.querySelector<HTMLInputElement>(`[data-task-title="${task.key}"]`)?.focus());
  }

  function move(key: string, by: number) {
    const i = tasks.findIndex((t) => t.key === key);
    const same = tasks.map((t, j) => ({ t, j })).filter((x) => x.t.phase === tasks[i].phase);
    const at = same.findIndex((x) => x.j === i);
    const other = same[at + by];
    if (!other) return;
    const next = [...tasks];
    [next[i], next[other.j]] = [next[other.j], next[i]];
    setTasks(next);
  }

  /** A task moved to another phase goes to the end of that phase, so numbers read in order. */
  function changePhase(key: string, phase: string) {
    const t = tasks.find((x) => x.key === key);
    if (!t) return;
    const rest = tasks.filter((x) => x.key !== key);
    const rank = (p: string) => phaseList.indexOf(p);
    let at = rest.length;
    for (let j = rest.length - 1; j >= 0; j--) { if (rank(rest[j].phase) <= rank(phase)) { at = j + 1; break; } if (j === 0) at = 0; }
    setTasks([...rest.slice(0, at), { ...t, phase }, ...rest.slice(at)]);
  }

  function setStart(t: PlanTask, choice: string) {
    if (choice === "day") return upTask(t.key, { rule: "day", ref: null, lag: 0, start_day: starts.get(t.key) ?? 0 });
    const [rule, ref] = choice.split(":") as [StartRule, string];
    upTask(t.key, { rule, ref, lag: 0 });
  }

  const unlinked = tasks.slice(1).filter((t) => !isLinked(t)).length;

  return (
    <div className="stack-4">
      {show !== "materials" ? (
        <div className="stack-4">
          <div className="plan__legend">
            <span><strong>How days work:</strong> pick what each task waits for. “After” starts the day after that task ends; “Alongside” starts on the same day (plus any days you add). VeriHO works out the day numbers, and when you change how long something takes, everything after it moves.</span>
            {unlinked > 1 ? (
              <button type="button" className="tn-btn" onClick={() => setTasks(chainTasks(tasks))}>
                <Icon name="bolt" />Link {unlinked} hand-typed days
              </button>
            ) : null}
          </div>
          {usualDays && spanDays(tasks) > usualDays ? (
            <div className="flash flash--warn" style={{ margin: 0 }}><Icon name="alert" /><span>These tasks need {spanDays(tasks)} days; the usual length is {usualDays}.</span></div>
          ) : null}
          <div className="rows plan">
            {phaseList.map((ph) => {
              const list = tasks.filter((t) => t.phase === ph);
              return (
                <div key={ph} style={{ display: "contents" }}>
                  <div className="rows__group">
                    <span className="tn-body-strong">{ph}</span>
                    <button type="button" className="tn-btn tn-btn--quiet" onClick={() => addTask(ph)}><Icon name="plus" size="sm" />Task</button>
                  </div>
                  {list.length === 0 ? <div className="plan__empty tn-caption">No tasks in this phase yet.</div> : null}
                  {list.map((t) => {
                    const start = starts.get(t.key) ?? 0;
                    const choice = isLinked(t) ? `${t.rule}:${t.ref}` : "day";
                    const candidates = tasks.filter((o) => o.key !== t.key && !waitsOn(tasks, o.key, t.key));
                    return (
                      <div key={t.key} className="plan__row">
                        <span className="plan__n tn-data">{number.get(t.key)}</span>
                        <div className="plan__what">
                          <input className="tn-input" data-task-title={t.key} value={t.title} placeholder="What is the work?" aria-label="Task" onChange={(e) => upTask(t.key, { title: e.target.value })} />
                          <div className="plan__tags">
                            <select className="tn-input tn-input--sm" value={t.trade} aria-label="Trade" onChange={(e) => upTask(t.key, { trade: e.target.value })}>{tradeList(t.trade).map((x) => <option key={x}>{x}</option>)}</select>
                            <select className="tn-input tn-input--sm" value={t.zone} aria-label="Zone" onChange={(e) => upTask(t.key, { zone: e.target.value as PlanTask["zone"] })}><option value="critical">{zones.critical}</option><option value="general">{zones.general}</option></select>
                            <select className="tn-input tn-input--sm" value={t.phase} aria-label="Phase" onChange={(e) => changePhase(t.key, e.target.value)}>{phaseList.map((p) => <option key={p}>{p}</option>)}</select>
                          </div>
                        </div>
                        <div className="plan__when">
                          <label className="plan__field">
                            <span className="tn-caption">Starts</span>
                            <select className="tn-input tn-input--sm" value={choice} aria-label="Starts" onChange={(e) => setStart(t, e.target.value)}>
                              <option value="day">On a set day</option>
                              {candidates.length ? <optgroup label="After this task ends">{candidates.map((o) => <option key={o.key} value={`after:${o.key}`}>After {name(o.key)}</option>)}</optgroup> : null}
                              {candidates.length ? <optgroup label="Alongside this task">{candidates.map((o) => <option key={o.key} value={`with:${o.key}`}>Alongside {name(o.key)}</option>)}</optgroup> : null}
                            </select>
                          </label>
                          {choice === "day" ? (
                            <label className="plan__field"><span className="tn-caption">Day</span><NumberBox value={t.start_day + 1} min={1} label="Starts on day" onChange={(d) => upTask(t.key, { start_day: d - 1 })} /></label>
                          ) : (
                            <label className="plan__field"><span className="tn-caption">{t.rule === "after" ? "Days gap" : "Days later"}</span><NumberBox value={t.lag ?? 0} label={t.rule === "after" ? "Days of gap after it ends" : "Days after it starts"} onChange={(d) => upTask(t.key, { lag: d })} /></label>
                          )}
                          <label className="plan__field"><span className="tn-caption">Takes</span><NumberBox value={t.duration_days} min={1} label="Number of days" onChange={(d) => upTask(t.key, { duration_days: d })} /></label>
                        </div>
                        <div className="plan__result">
                          <span className="tn-data plan__days">{dayRange(start, t.duration_days)}</span>
                          <span className="plan__bar" aria-hidden="true"><span style={{ left: `${(start / span) * 100}%`, width: `${Math.max(1.5, (t.duration_days / span) * 100)}%` }} /></span>
                        </div>
                        <div className="plan__tools">
                          <button type="button" className="tn-btn tn-btn--quiet" aria-label="Move up" onClick={() => move(t.key, -1)}>↑</button>
                          <button type="button" className="tn-btn tn-btn--quiet" aria-label="Move down" onClick={() => move(t.key, 1)}>↓</button>
                          <button type="button" className="tn-btn tn-btn--quiet" aria-label={`Remove ${t.title || "task"}`} onClick={() => onChange(removeTask(tasks, materials, t.key))}><Icon name="x" /></button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
          <p className="tn-caption">Plan length: {spanDays(tasks) || 0} days. Day 1 is the project&apos;s start date; each project turns these into real dates.</p>
        </div>
      ) : null}

      {show !== "tasks" ? (
        <div className="stack-4">
          <div className="plan__legend">
            <span><strong>Materials:</strong> pick the task each one is needed for and how many days before it starts it must be on site. VeriHO subtracts the supplier&apos;s lead time to get the order-by day, and alerts procurement two days before.</span>
            <button type="button" className="tn-btn" onClick={() => onChange({ tasks, materials: [...materials, { key: newKey("m"), item: "", trade: trades[0] ?? "Civil", qty: null, unit: "", lead_time_days: 7, need_day: 0, ref: tasks[0]?.key ?? null, offset: 0, source: "template" }] })}>
              <Icon name="plus" size="sm" />Material
            </button>
          </div>
          <div className="rows plan">
            {materials.length === 0 ? <div className="empty">No materials yet.</div> : materials.map((m) => {
              const linked = !!m.ref && byKey.has(m.ref);
              const need = linked ? Math.max(0, (starts.get(m.ref!) ?? 0) - (m.offset ?? 0)) : m.need_day;
              return (
                <div key={m.key} className="plan__row plan__row--mat">
                  <div className="plan__what">
                    <input className="tn-input" value={m.item} placeholder="Item" aria-label="Item" onChange={(e) => upMat(m.key, { item: e.target.value })} />
                    <div className="plan__tags">
                      <select className="tn-input tn-input--sm" value={m.trade} aria-label="Trade" onChange={(e) => upMat(m.key, { trade: e.target.value })}>{tradeList(m.trade).map((x) => <option key={x}>{x}</option>)}</select>
                      <input className="tn-input tn-input--sm" type="number" value={m.qty ?? ""} placeholder="Qty" aria-label="Quantity" style={{ width: 80 }} onChange={(e) => upMat(m.key, { qty: e.target.value === "" ? null : Number(e.target.value) })} />
                      <input className="tn-input tn-input--sm" value={m.unit ?? ""} placeholder="Unit" aria-label="Unit" style={{ width: 90 }} onChange={(e) => upMat(m.key, { unit: e.target.value })} />
                    </div>
                  </div>
                  <div className="plan__when">
                    <label className="plan__field">
                      <span className="tn-caption">Needed for</span>
                      <select className="tn-input tn-input--sm" value={linked ? m.ref! : ""} aria-label="Needed for" onChange={(e) => upMat(m.key, e.target.value ? { ref: e.target.value, offset: 0 } : { ref: null, offset: 0, need_day: need })}>
                        <option value="">A set day</option>
                        {tasks.map((t) => <option key={t.key} value={t.key}>{name(t.key)}</option>)}
                      </select>
                    </label>
                    {linked ? (
                      <label className="plan__field"><span className="tn-caption">Days before</span><NumberBox value={m.offset ?? 0} label="On site this many days before the task starts" onChange={(d) => upMat(m.key, { offset: d })} /></label>
                    ) : (
                      <label className="plan__field"><span className="tn-caption">Day</span><NumberBox value={m.need_day + 1} min={1} label="Needed on site on day" onChange={(d) => upMat(m.key, { need_day: d - 1 })} /></label>
                    )}
                    <label className="plan__field"><span className="tn-caption">Lead time</span><NumberBox value={m.lead_time_days} label="Days from order to delivery" onChange={(d) => upMat(m.key, { lead_time_days: d })} /></label>
                  </div>
                  <div className="plan__result">
                    <span className="tn-data plan__days">On site day {need + 1}</span>
                    <span className="tn-caption">{orderDayLabel(need - m.lead_time_days)}</span>
                  </div>
                  <div className="plan__tools">
                    <button type="button" className="tn-btn tn-btn--quiet" aria-label={`Remove ${m.item || "material"}`} onClick={() => onChange({ tasks, materials: materials.filter((x) => x.key !== m.key) })}><Icon name="x" /></button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
}
