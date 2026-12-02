import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { canManage, requirePage } from "@/lib/auth";
import { menu, type Command, type MenuItem } from "@/lib/commands";
import { configOf, KIND_HELP, nextStatus, statusLabel, type TemplateConfig } from "@/lib/templateConfig";
import { db, signedUrls } from "@/lib/db";
import { diffDays, fmtDate, fmtShort, fmtTime, fmtWhen, istDate, plural, today } from "@/lib/dates";
import { progressOf } from "@/lib/insights";
import { phaseRank } from "@/lib/planner";
import { reportUrl } from "@/lib/report";
import { shareUrl } from "@/lib/messaging/whatsapp";
import { whatsappOpen } from "@/lib/notify";
import { dayRange } from "@/lib/schedule";
import type { Decision, Material, MaterialStatus, Person, Project, Task, Update } from "@/lib/types";
import { DayCounter, Flash, KindIcon, MaterialStatusTag, Photo, SourceTag, StatusTag, TradeTag, ZoneTag, stampFor } from "@/components/ui";
import { CopyLink } from "@/components/CopyLink";
import { Do, Edit, QuickAdd } from "@/components/Edit";
import { MenuButton } from "@/components/Workbench";
import { Icon } from "@/components/Icon";
import { addDecisionAction } from "../../actions";

type Tab = "updates" | "tasks" | "materials" | "report";
interface Perms { manage: boolean; materials: boolean; tasks: boolean }

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { data } = /^[0-9a-f-]{36}$/.test(id) ? await db().from("projects").select("name").eq("id", id).maybeSingle() : { data: null };
  return { title: data?.name ?? "Project" };
}

function Hidden({ fields }: { fields: Record<string, string> }) {
  return <>{Object.entries(fields).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}</>;
}

const MATERIAL_WORD: Record<MaterialStatus, string> = { to_order: "Back to To order", ordered: "Mark ordered", received: "Mark received", issue: "Report a problem" };

export default async function ProjectPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ tab?: string; msg?: string }> }) {
  const { id } = await params;
  const { tab: tabParam, msg } = await searchParams;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const sb = db();
  const { data: pd } = await sb.from("projects").select("*").eq("id", id).maybeSingle();
  if (!pd) notFound();
  const project = pd as Project;
  const viewer = await requirePage();
  const manage = canManage(viewer);
  const me = viewer.person?.id;
  // Doctors read their report; supervisors see their own sites only.
  if (viewer.role === "doctor") redirect(project.doctor_id === me ? `/r/${project.report_token}` : "/me");
  if (viewer.role === "supervisor" && project.supervisor_id !== me && viewer.person?.current_project_id !== project.id) redirect("/me");
  const cfg = configOf(project);
  const perms: Perms = { manage, materials: manage || viewer.role === "procurement", tasks: manage || viewer.role === "supervisor" };
  const tab: Tab = (["updates", "tasks", "materials", "report"] as Tab[]).includes(tabParam as Tab) && (manage || tabParam !== "report") ? (tabParam as Tab) : "updates";
  const t0 = today();

  const [tr, mr, ur, dr, pr] = await Promise.all([
    sb.from("tasks").select("*").eq("project_id", id),
    sb.from("materials").select("*").eq("project_id", id).order("order_by"),
    sb.from("updates").select("*").eq("project_id", id).order("received_at", { ascending: false }).limit(200),
    sb.from("decisions").select("*").eq("project_id", id).order("asked_at", { ascending: false }),
    sb.from("people").select("*"),
  ]);
  const tasks = ((tr.data ?? []) as Task[]).sort((a, b) => phaseRank(a.phase, cfg.phases) - phaseRank(b.phase, cfg.phases) || a.planned_start.localeCompare(b.planned_start) || a.sort - b.sort);
  const materials = (mr.data ?? []) as Material[];
  const updates = (ur.data ?? []) as Update[];
  const decisions = (dr.data ?? []) as Decision[];
  const everyone = ((pr.data ?? []) as Person[]).map(({ pass_hash: _h, ...p }: Person & { pass_hash?: string }) => p as Person);
  const people = new Map(everyone.map((p) => [p.id, p]));
  const head = everyone.find((p) => p.role === "head")?.name ?? "the head";
  const prog = progressOf(project, tasks, t0);
  const sup = project.supervisor_id ? people.get(project.supervisor_id) : undefined;
  const doc = project.doctor_id ? people.get(project.doctor_id) : undefined;
  const pendingCount = updates.filter((u) => u.status === "pending").length;
  const toOrder = materials.filter((m) => m.status === "to_order" && diffDays(m.order_by, t0) <= 2).length;
  const lateTasks = tasks.filter((t) => t.status !== "done" && diffDays(t0, t.planned_end) > 0).length;
  const here = `/projects/${id}`;
  const url = reportUrl(project);
  const pcmd: Command = { type: "project.patch", id, patch: {} };
  const options = (role: Person["role"], none = "Not set") => [{ value: "", label: none }, ...everyone.filter((p) => p.role === role).map((p) => ({ value: p.id, label: p.name }))];
  const assign = (column: "supervisor_id" | "doctor_id" | "coordinator_id", role: Person["role"], current: string | null): MenuItem => ({
    label: `${role[0].toUpperCase()}${role.slice(1)}`,
    items: options(role, "Nobody").map((o) => ({ label: o.label, checked: (current ?? "") === o.value, command: { type: "project.patch", id, patch: { [column]: o.value || null } } })),
  });

  const tabs: { key: Tab; label: string; count?: number }[] = [
    { key: "updates", label: "Updates", count: pendingCount || undefined },
    { key: "tasks", label: "Tasks", count: lateTasks || undefined },
    { key: "materials", label: "Materials", count: toOrder || undefined },
    { key: "report", label: "Doctor report" },
  ];

  const projectMenu = menu(`${project.code} · ${project.name}`, manage ? [
    { label: "Rename", icon: "text", edit: "name" },
    { label: "Change the start date", icon: "calendar", edit: "start_date", hint: "moves open work" },
    assign("supervisor_id", "supervisor", project.supervisor_id),
    assign("doctor_id", "doctor", project.doctor_id),
    { label: "Status", items: (["active", "handover", "closed"] as const).map((s) => ({ label: s[0].toUpperCase() + s.slice(1), checked: project.status === s, command: { type: "project.patch", id, patch: { status: s } } })) },
    { sep: true },
    { label: "Send the doctor's report now", icon: "send", command: { type: "project.report", id } },
    { label: "Remind the supervisor", icon: "send", command: { type: "project.remind", id }, disabled: !project.supervisor_id },
    { label: "Copy the doctor's report link", icon: "copy", copy: url },
    { label: "Open the doctor's report", icon: "external", href: `/r/${project.report_token}`, newTab: true },
  ] : [{ label: "Copy page link", icon: "copy", copy: `${here}` }]);

  return (
    <main className="page">
      {msg ? <Flash>{msg}</Flash> : null}
      <Link href={manage ? "/projects" : "/me"} className="tn-btn tn-btn--quiet" style={{ marginLeft: -16, marginBottom: 8 }}>
        <Icon name="back" />
        {manage ? "Projects" : "My work"}
      </Link>
      <div className="page-head" style={{ alignItems: "flex-start" }} data-menu={projectMenu}>
        <div className="page-head__text" style={{ gap: 8 }}>
          <span className="tn-stamp">
            {project.code} · <Edit value={project.city} cmd={pcmd} field="city" label="City" readOnly={!manage} />
            {project.status !== "active" ? ` · ${project.status}` : ""}
          </span>
          <h1 className="tn-display"><Edit value={project.name} cmd={pcmd} field="name" label="Project name" readOnly={!manage} /></h1>
          <p className="tn-muted">
            Supervisor <Edit value={project.supervisor_id ?? ""} cmd={pcmd} field="supervisor_id" kind="select" options={options("supervisor")} display={sup?.name} placeholder={manage ? "assign" : "not set"} label="Supervisor" readOnly={!manage} />
            {" · "}Doctor <Edit value={project.doctor_id ?? ""} cmd={pcmd} field="doctor_id" kind="select" options={options("doctor")} display={doc?.name} placeholder={manage ? "assign" : "not set"} label="Doctor" readOnly={!manage} />
            {" · "}{project.start_date > t0 ? "Starts" : "Started"} <Edit value={project.start_date} cmd={pcmd} field="start_date" kind="date" display={fmtDate(project.start_date)} label="Start date (open tasks and unordered materials move with it)" readOnly={!manage} />
          </p>
        </div>
        <div className="tn-row" style={{ minWidth: 280, flex: "0 1 460px", alignItems: "flex-start", flexWrap: "nowrap" }}>
          <DayCounter progress={prog} />
          <MenuButton label="Project actions" />
        </div>
      </div>

      <nav className="tabs" aria-label="Project sections">
        {tabs.filter((t) => manage || t.key !== "report").map((t) => (
          <Link key={t.key} href={`${here}?tab=${t.key}`} aria-current={tab === t.key ? "page" : undefined}>
            {t.label}
            {t.count ? <span className="nav-count">{t.count}</span> : null}
          </Link>
        ))}
      </nav>

      {tab === "updates" ? <UpdatesTab /> : null}
      {tab === "tasks" ? <TasksTab project={project} tasks={tasks} cfg={cfg} perms={perms} /> : null}
      {tab === "materials" ? <MaterialsTab head={head} project={project} materials={materials} cfg={cfg} perms={perms} /> : null}
      {tab === "report" ? (
        <section className="split">
          <div className="stack-4">
            <div className="card stack-4">
              <div className="stack-2">
                <h2 className="tn-heading">Doctor&apos;s report</h2>
                <p className="tn-muted">
                  One link that never changes: it always shows today, and earlier days are inside. Share it with the doctor once.
                  {doc ? ` ${doc.name} can send REPORT to Tensor on WhatsApp any time to get it.` : ""}
                  {project.last_report_sent_on ? ` Last sent ${fmtDate(project.last_report_sent_on)}.` : " Not sent yet."}
                </p>
              </div>
              <CopyLink value={url} label="Doctor report link" />
              <div className="tn-row">
                <Do cmd={{ type: "project.report", id }} tone="primary" icon="send">Send report now</Do>
                {doc && !whatsappOpen(doc) && shareUrl(doc.whatsapp_id ?? doc.phone, `${doc.name}, here is the site report for ${project.name}: ${url}`) ? (
                  <a className="tn-btn" href={shareUrl(doc.whatsapp_id ?? doc.phone, `${doc.name}, here is the site report for ${project.name}: ${url}`)!} target="_blank" rel="noreferrer"><Icon name="send" />Send from my WhatsApp</a>
                ) : null}
                <a className="tn-btn" href={`/r/${project.report_token}`} target="_blank" rel="noreferrer"><Icon name="external" />Open report</a>
              </div>
              {!doc ? <p className="tn-caption">Assign a doctor at the top of this page to send reports.</p>
                : !whatsappOpen(doc) ? <p className="tn-caption">WhatsApp only lets Tensor message {doc.name} within 24 hours of their last message to it. Outside that, use Send from my WhatsApp: it opens your WhatsApp with the message typed in, free.</p> : null}
            </div>
            <div className="card stack-4">
              <h2 className="tn-heading">Decisions for the doctor</h2>
              {decisions.length === 0 ? <p className="tn-muted">No questions yet.</p> : (
                <div className="rows">
                  {decisions.map((d) => (
                    <div key={d.id} className="rowi" data-menu={menu("Decision", [{ label: "Copy the question", icon: "copy", copy: d.question }])}>
                      <div className="rowi__main">
                        <span className="rowi__title">{d.question}</span>
                        <span className="rowi__meta">Asked {fmtWhen(d.asked_at)}{d.answer_note ? ` · “${d.answer_note}”` : ""}</span>
                      </div>
                      <div className="rowi__side">
                        {d.answer === "approved" ? <StatusTag>Approved {d.answered_at ? fmtShort(istDate(d.answered_at)) : ""}</StatusTag>
                          : d.answer === "change" ? <StatusTag tone="attention" icon="refresh">Change requested</StatusTag>
                          : <StatusTag tone="attention">Waiting {plural(diffDays(t0, istDate(d.asked_at)), "day")}</StatusTag>}
                      </div>
                    </div>
                  ))}
                </div>
              )}
              <form action={addDecisionAction} className="stack-2">
                <Hidden fields={{ project_id: id, back: `${here}?tab=report` }} />
                <label className="tn-field">
                  <span className="tn-label">Ask the doctor</span>
                  <input className="tn-input" name="question" placeholder="Approve reception colour: warm grey" maxLength={200} />
                  <span className="tn-help">Shows in the report with Approve and Request change buttons.</span>
                </label>
                <div><button className="tn-btn"><Icon name="plus" />Add question</button></div>
              </form>
            </div>
          </div>
          <aside className="card stack-4" id="edit">
            <div className="stack-2">
              <h2 className="tn-heading">Project</h2>
              <p className="tn-caption">Click any underlined value to change it.</p>
            </div>
            <dl className="kv">
              <dt>Code</dt><dd className="tn-data">{project.code}</dd>
              <dt>Planned</dt><dd><Edit value={project.planned_days} cmd={pcmd} field="planned_days" kind="number" min={1} display={plural(project.planned_days, "day")} label="Planned days" /></dd>
              <dt>Handover</dt><dd>{fmtDate(prog.handoverProjected)}</dd>
              <dt>Status</dt><dd><Edit value={project.status} cmd={pcmd} field="status" kind="select" options={[{ value: "active", label: "Active" }, { value: "handover", label: "Handover" }, { value: "closed", label: "Closed" }]} label="Status" /></dd>
              <dt>Coordinator</dt><dd><Edit value={project.coordinator_id ?? ""} cmd={pcmd} field="coordinator_id" kind="select" options={options("coordinator")} display={project.coordinator_id ? people.get(project.coordinator_id)?.name : undefined} placeholder="assign" label="Coordinator" /></dd>
              {cfg.project_fields.map((f) => (
                <div key={f.key} style={{ display: "contents" }}>
                  <dt>{f.label}</dt>
                  <dd>
                    <Edit
                      value={project.details?.[f.key] ?? ""}
                      cmd={pcmd}
                      field={`detail:${f.key}`}
                      kind={f.kind === "date" ? "date" : f.kind === "person" ? "select" : "text"}
                      options={f.kind === "person" ? [{ value: "", label: "Not set" }, ...everyone.map((p) => ({ value: p.name, label: p.name }))] : undefined}
                      display={f.kind === "date" && project.details?.[f.key] ? fmtDate(project.details[f.key]) : undefined}
                      placeholder={f.required ? "Missing: add" : "Add"}
                      label={f.label}
                    />
                  </dd>
                </div>
              ))}
              <dt>Zones</dt>
              <dd>
                <Edit value={cfg.zone_labels.critical} cmd={pcmd} field="zone_critical" label="Name of the sensitive zone" /> · <Edit value={cfg.zone_labels.general} cmd={pcmd} field="zone_general" label="Name of the other zone" />
              </dd>
            </dl>
            <div className="stack-2">
              <span className="tn-label">Order notes</span>
              <Edit value={project.order_notes ?? ""} cmd={pcmd} field="order_notes" kind="textarea" placeholder="Add notes from the order" label="Order notes" className="review__raw" />
            </div>
          </aside>
        </section>
      ) : null}
    </main>
  );

  async function UpdatesTab() {
    const urls = await signedUrls(updates.map((u) => u.media_path));
    const byDay = new Map<string, Update[]>();
    for (const u of updates) {
      if (u.status === "held") continue;
      const d = istDate(u.received_at);
      byDay.set(d, [...(byDay.get(d) ?? []), u]);
    }
    const held = updates.filter((u) => u.status === "held");
    const last = updates[0];
    return (
      <section>
        <div className="row-between" style={{ marginBottom: 16 }}>
          <p className="tn-muted">{last ? `Last update ${fmtWhen(last.received_at)}` : "No updates from site yet."}</p>
          <div className="tn-row">
            {manage && pendingCount ? <Link href="/inbox" className="tn-btn"><Icon name="inbox" />Review {pendingCount}</Link> : null}
            {manage && project.supervisor_id ? <Do cmd={{ type: "project.remind", id }} tone="quiet" icon="send">Remind {sup?.name ?? "supervisor"}</Do> : null}
          </div>
        </div>
        {[...byDay.entries()].map(([day, list]) => (
          <div key={day}>
            <div className="day-head">
              <h2 className="tn-heading">{fmtDate(day)}</h2>
              <span className="tn-caption">Day {diffDays(day, project.start_date) + 1} · {plural(list.length, "update")}</span>
            </div>
            <div className="timeline">
              {list.map((u) => (
                <article key={u.id} className="tn-entry" data-menu={menu("Site update", [
                  manage && u.status === "pending" ? { label: "Review in the inbox", icon: "inbox", href: "/inbox" } : null,
                  { label: "Copy the note", icon: "copy", copy: u.note ?? u.raw_text ?? "" },
                  u.media_path && urls.get(u.media_path) ? { label: "Open the photo", icon: "external", href: urls.get(u.media_path)!, newTab: true } : null,
                ])}>
                  <div className="tn-entry__head">
                    <TradeTag trade={u.trade} />
                    <ZoneTag zone={u.zone} label={u.zone ? cfg.zone_labels[u.zone] : undefined} />
                    {u.status === "pending" ? <StatusTag tone="attention" icon="inbox">To review</StatusTag> : null}
                    {u.is_issue ? <StatusTag tone="overdue">Issue</StatusTag> : null}
                    <span className="tn-entry__time">{fmtTime(u.received_at)}</span>
                  </div>
                  <Photo url={u.media_path ? urls.get(u.media_path) ?? null : null} kind={u.kind} stamp={stampFor(u.received_at, project.city)} alt={u.note ?? "Site update"} />
                  <p className="tn-entry__note">{u.note ?? u.raw_text}</p>
                  <p className="tn-entry__who">
                    {u.person_id ? people.get(u.person_id)?.name : "Unknown"}
                    {u.status === "approved" ? ` · ${(u.final_routes ?? []).length ? `sent to ${(u.final_routes ?? []).map((r) => (r === "head" ? head : r)).join(", ")}` : "filed"}` : ""}
                    {u.auto_routed ? " · autopilot" : ""}
                  </p>
                </article>
              ))}
            </div>
          </div>
        ))}
        {held.length ? (
          <section className="section">
            <h2 className="tn-heading" style={{ marginBottom: 12 }}>Held</h2>
            <div className="rows">
              {held.map((u) => (
                <div key={u.id} className="rowi" data-menu={menu("Held update", [manage ? { label: "Reopen", icon: "refresh", command: { type: "update.reopen", id: u.id } } : null, { label: "Copy the note", icon: "copy", copy: u.note ?? u.raw_text ?? "" }])}>
                  <div className="rowi__main">
                    <span className="rowi__title">{u.note ?? u.raw_text}</span>
                    <span className="rowi__meta"><KindIcon kind={u.kind} />{fmtWhen(u.received_at)}</span>
                  </div>
                  <div className="rowi__side">{manage ? <Do cmd={{ type: "update.reopen", id: u.id }} tone="quiet">Reopen</Do> : null}</div>
                </div>
              ))}
            </div>
          </section>
        ) : null}
      </section>
    );
  }
}

function TaskStatusBadge({ task, cfg, late }: { task: Task; cfg: TemplateConfig; late: number }) {
  const label = statusLabel(cfg, task.status, task.status_label);
  if (task.status === "blocked") return <StatusTag tone="overdue">{label}</StatusTag>;
  if (task.status !== "done" && late > 0) return <StatusTag tone="attention">Late {plural(late, "day")} · {label}</StatusTag>;
  if (task.status === "done") return <StatusTag>{label}</StatusTag>;
  return <StatusTag icon={task.status === "doing" ? "bolt" : "clock"}>{label}</StatusTag>;
}

function TasksTab({ project, tasks, cfg, perms }: { project: Project; tasks: Task[]; cfg: TemplateConfig; perms: Perms }) {
  const t0 = today();
  const pid = project.id;
  const phases = [...new Set([...cfg.phases, ...tasks.map((t) => t.phase)])];
  const zoneOptions = [{ value: "critical", label: cfg.zone_labels.critical }, { value: "general", label: cfg.zone_labels.general }];
  const open = tasks.filter((t) => t.status !== "done");
  const ro = !perms.manage;

  function taskMenu(t: Task, phaseIndex: number): string {
    const statusItems: MenuItem[] = cfg.task_statuses.map((s) => ({
      label: s.label, hint: KIND_HELP[s.kind].split(":")[0].toLowerCase(), checked: statusLabel(cfg, t.status, t.status_label) === s.label,
      command: { type: "task.status", id: t.id, status: s.kind, label: s.label },
    }));
    if (!perms.manage) return menu(t.title, perms.tasks ? statusItems : [{ label: "Copy name", icon: "copy", copy: t.title }]);
    const later = open.filter((x) => x.planned_start >= t.planned_start).map((x) => x.id);
    const shift = (days: number, ids = [t.id]): Command => ({ type: "plan.shift", taskIds: ids, days });
    return menu(t.title, [
      { label: "Rename", icon: "text", edit: "title" },
      { label: "Status", items: statusItems },
      { label: "Change the start", icon: "calendar", edit: "planned_start" },
      { label: "Change how many days it takes", icon: "clock", edit: "duration" },
      { label: "Move", items: [
        { label: "1 day later", command: shift(1) },
        { label: "1 week later", command: shift(7) },
        { label: "1 day earlier", command: shift(-1) },
        { sep: true },
        { label: `This and ${plural(later.length - 1, "later task")}: 1 day later`, command: shift(1, later), disabled: later.length < 2 },
        { label: `This and ${plural(later.length - 1, "later task")}: 1 week later`, command: shift(7, later), disabled: later.length < 2 },
      ] },
      { label: "Phase", items: phases.map((p) => ({ label: p, checked: p === t.phase, command: { type: "task.patch", id: t.id, patch: { phase: p } } })) },
      { label: "Trade", items: [...new Set([...cfg.trades, t.trade])].map((x) => ({ label: x, checked: x === t.trade, command: { type: "task.patch", id: t.id, patch: { trade: x } } })) },
      { label: "Zone", items: zoneOptions.map((z) => ({ label: z.label, checked: z.value === t.zone, command: { type: "task.patch", id: t.id, patch: { zone: z.value } } })) },
      { sep: true },
      { label: "Add a task to this phase", icon: "plus", click: `#qa-task-${phaseIndex}` },
      { label: "Duplicate", icon: "copy", command: { type: "task.duplicate", id: t.id } },
      { label: "Copy name", icon: "copy", copy: t.title },
      { sep: true },
      { label: "Delete task", icon: "x", danger: true, confirm: true, command: { type: "task.delete", id: t.id } },
    ]);
  }

  function phaseMenu(phase: string, i: number, count: number): string {
    const others = phases.filter((p) => p !== phase);
    return menu(`Phase · ${phase}`, [
      { label: "Rename", icon: "text", edit: "to" },
      { label: "Add a task", icon: "plus", click: `#qa-task-${i}` },
      { label: `Mark ${plural(count, "task")} done`, icon: "check", command: { type: "phase.done", projectId: pid, name: phase }, disabled: !count, confirm: true },
      { label: "Move up", command: { type: "phase.move", projectId: pid, name: phase, by: -1 }, disabled: i === 0 },
      { label: "Move down", command: { type: "phase.move", projectId: pid, name: phase, by: 1 }, disabled: i === phases.length - 1 },
      { sep: true },
      tasks.some((t) => t.phase === phase)
        ? { label: "Remove phase", icon: "x", danger: true, disabled: !others.length, items: others.map((p) => ({ label: `Move its tasks to ${p}`, command: { type: "phase.remove", projectId: pid, name: phase, moveTo: p } })) }
        : { label: "Remove phase", icon: "x", danger: true, disabled: !others.length, command: { type: "phase.remove", projectId: pid, name: phase } },
    ]);
  }

  return (
    <section className="stack-4">
      {perms.manage ? <p className="tn-caption">Click a name or date to change it. Right-click a task or phase (or use ⋯) for more.</p> : null}
      <div className="rows">
        {phases.map((phase, i) => {
          const list = tasks.filter((t) => t.phase === phase);
          const done = list.filter((t) => t.status === "done").length;
          return (
            <div key={phase} style={{ display: "contents" }}>
              <div className="rows__group" data-menu={perms.manage ? phaseMenu(phase, i, list.length - done) : undefined}>
                <span className="tn-body-strong"><Edit value={phase} cmd={{ type: "phase.rename", projectId: pid, from: phase, to: "" }} field="to" label="Phase name" readOnly={ro} /></span>
                <span className="tn-row">
                  <span className="tn-caption">{done} / {list.length} {statusLabel(cfg, "done").toLowerCase()}</span>
                  {perms.manage ? <MenuButton label={`Actions for ${phase}`} /> : null}
                </span>
              </div>
              {list.map((t) => {
                const late = diffDays(t0, t.planned_end);
                const length = diffDays(t.planned_end, t.planned_start) + 1;
                const next = nextStatus(cfg, t.status, t.status_label);
                const tcmd: Command = { type: "task.patch", id: t.id, patch: {} };
                return (
                  <div key={t.id} id={`t-${t.id}`} className={`rowi${t.status === "done" ? " rowi--done" : ""}`} data-menu={taskMenu(t, i)}>
                    <div className="rowi__main">
                      <span className="rowi__title"><Edit value={t.title} cmd={tcmd} field="title" label="Task name" readOnly={ro} /></span>
                      <span className="rowi__meta">
                        <Edit value={t.trade} cmd={tcmd} field="trade" kind="select" options={[...new Set([...cfg.trades, t.trade])].map((x) => ({ value: x, label: x }))} display={<TradeTag trade={t.trade} />} label="Trade" readOnly={ro} />
                        <Edit value={t.zone} cmd={tcmd} field="zone" kind="select" options={zoneOptions} display={<ZoneTag zone={t.zone} label={cfg.zone_labels[t.zone]} />} label="Zone" readOnly={ro} />
                        <span className="when tn-data">
                          <Edit value={t.planned_start} cmd={tcmd} field="planned_start" kind="date" display={fmtShort(t.planned_start)} label="Start (keeps the length)" readOnly={ro} />
                          <span>–</span>
                          <Edit value={t.planned_end} cmd={tcmd} field="planned_end" kind="date" display={fmtShort(t.planned_end)} label="End" readOnly={ro} />
                        </span>
                        <span>· <Edit value={length} cmd={tcmd} field="duration" kind="number" min={1} display={plural(length, "day")} label="How many days it takes" readOnly={ro} /></span>
                        <span className="tn-caption">({dayRange(diffDays(t.planned_start, project.start_date), length).toLowerCase()})</span>
                        <SourceTag source={t.source} />
                      </span>
                    </div>
                    <div className="rowi__side">
                      <TaskStatusBadge task={t} cfg={cfg} late={late} />
                      {perms.tasks && next ? <Do cmd={{ type: "task.status", id: t.id, status: next.kind, label: next.label }}>{next.label}</Do> : null}
                      {perms.tasks ? <MenuButton label={`Actions for ${t.title}`} /> : null}
                    </div>
                  </div>
                );
              })}
              {perms.manage ? <QuickAdd id={`qa-task-${i}`} cmd={{ type: "task.add", projectId: pid, phase, title: "" }} field="title" placeholder={`Add a task to ${phase}`} label={`New task in ${phase}`} /> : list.length ? null : <div className="plan__empty tn-caption">No tasks.</div>}
            </div>
          );
        })}
        {perms.manage ? <QuickAdd cmd={{ type: "phase.add", projectId: pid, name: "" }} field="name" placeholder="Add a phase" label="New phase" /> : null}
      </div>
      {perms.manage ? <ProjectLists project={project} cfg={cfg} /> : null}
    </section>
  );
}

/** This project's own trades and status words: renaming one renames it on every row. */
function ProjectLists({ project, cfg }: { project: Project; cfg: TemplateConfig }) {
  const chip = (list: "trades" | "statuses", name: string, extra?: string) => (
    <span key={name} className="chipedit" data-menu={menu(name, [
      { label: "Rename", icon: "text", edit: "to" },
      { label: "Remove", icon: "x", danger: true, confirm: true, command: { type: "list.remove", projectId: project.id, list, name } },
    ])}>
      <Edit value={name} cmd={{ type: "list.rename", projectId: project.id, list, from: name, to: "" }} field="to" label={list === "trades" ? "Trade name" : "Status name"} />
      {extra ? <span className="tn-caption">{extra}</span> : null}
      <MenuButton label={`Actions for ${name}`} />
    </span>
  );
  return (
    <details className="card more">
      <summary>Trades and status words for this project</summary>
      <div className="stack-4" style={{ paddingTop: 8 }}>
        <p className="tn-caption">Changes here apply to this project only. Renaming one changes it on every task and material that uses it.</p>
        <div className="stack-2">
          <span className="tn-label">Trades</span>
          <div className="chiprow">{cfg.trades.map((t) => chip("trades", t))}</div>
          <div className="rows"><QuickAdd cmd={{ type: "list.add", projectId: project.id, list: "trades", name: "" }} field="name" placeholder="Add a trade" label="New trade" /></div>
        </div>
        <div className="stack-2">
          <span className="tn-label">Task statuses</span>
          <div className="chiprow">{cfg.task_statuses.map((s) => chip("statuses", s.label, `· ${KIND_HELP[s.kind].split(":")[0].toLowerCase()}`))}</div>
          <div className="rows"><QuickAdd cmd={{ type: "list.add", projectId: project.id, list: "statuses", name: "", kind: "doing" }} field="name" placeholder="Add a status that means work is going on" label="New status" /></div>
        </div>
      </div>
    </details>
  );
}

function MaterialsTab({ project, materials, head, cfg, perms }: { project: Project; materials: Material[]; head: string; cfg: TemplateConfig; perms: Perms }) {
  const t0 = today();
  const rank = (m: Material) => (m.status === "issue" ? 0 : m.status === "to_order" ? 1 : m.status === "ordered" ? 2 : 3);
  const list = [...materials].sort((a, b) => rank(a) - rank(b) || a.order_by.localeCompare(b.order_by));
  const ro = !perms.materials;

  function materialMenu(m: Material): string {
    const statuses = (["ordered", "received", "issue", "to_order"] as MaterialStatus[]).filter((s) => s !== m.status);
    if (!perms.materials) return menu(m.item, [{ label: "Copy name", icon: "copy", copy: m.item }]);
    return menu(m.item, [
      ...statuses.map((s): MenuItem => ({ label: MATERIAL_WORD[s], icon: s === "issue" ? "alert" : s === "to_order" ? "refresh" : "check", command: { type: "material.status", id: m.id, status: s, ...(s === "issue" ? { note: "Problem reported" } : {}) } })),
      perms.manage && m.status === "to_order" ? { label: `Escalate to ${head}`, icon: "alert", command: { type: "material.escalate", id: m.id } } : null,
      { sep: true },
      { label: "Rename", icon: "text", edit: "item" },
      { label: "Change the date it is needed", icon: "calendar", edit: "need_by" },
      { label: "Change the lead time", icon: "clock", edit: "lead_time_days" },
      { label: "Set the vendor", edit: "vendor" },
      { label: "Add a note", edit: "note" },
      { sep: true },
      perms.manage ? { label: "Duplicate", icon: "copy", command: { type: "material.duplicate", id: m.id } } : null,
      { label: "Copy name", icon: "copy", copy: m.item },
      perms.manage ? { sep: true } : null,
      perms.manage ? { label: "Delete material", icon: "x", danger: true, confirm: true, command: { type: "material.delete", id: m.id } } : null,
    ]);
  }

  return (
    <section className="stack-4">
      <p className="tn-muted">Order-by = needed on site − lead time. Procurement is alerted 2 days before; unordered after 24 hours goes to {head}.{perms.materials ? " Click a value to change it; right-click a row for more." : ""}</p>
      <div className="rows">
        {list.map((m) => {
          const days = diffDays(m.order_by, t0);
          const mcmd: Command = { type: "material.patch", id: m.id, patch: {} };
          return (
            <div key={m.id} id={`m-${m.id}`} className={`rowi${m.status === "received" ? " rowi--done" : ""}`} data-menu={materialMenu(m)}>
              <div className="rowi__main">
                <span className="rowi__title">
                  <Edit value={m.item} cmd={mcmd} field="item" label="Material" readOnly={ro} />
                  <span className="tn-data tn-muted"> · <Edit value={m.qty} cmd={mcmd} field="qty" kind="number" min={0} placeholder="qty" label="Quantity" readOnly={ro} /> <Edit value={m.unit} cmd={mcmd} field="unit" placeholder="unit" label="Unit" readOnly={ro} /></span>
                </span>
                <span className="rowi__meta">
                  <Edit value={m.trade} cmd={mcmd} field="trade" kind="select" options={[...new Set([...cfg.trades, m.trade])].map((x) => ({ value: x, label: x }))} display={<TradeTag trade={m.trade} />} label="Trade" readOnly={ro} />
                  <span>Order by <span className="tn-data">{fmtShort(m.order_by)}</span></span>
                  <span>· need <Edit value={m.need_by} cmd={mcmd} field="need_by" kind="date" display={<span className="tn-data">{fmtShort(m.need_by)}</span>} label="Needed on site" readOnly={ro} /></span>
                  <span>· lead <Edit value={m.lead_time_days} cmd={mcmd} field="lead_time_days" kind="number" min={0} display={<span className="tn-data">{m.lead_time_days}d</span>} label="Lead time in days" readOnly={ro} /></span>
                  <span>· <Edit value={m.vendor} cmd={mcmd} field="vendor" placeholder="vendor" label="Vendor" readOnly={ro} /></span>
                  <span>· <Edit value={m.note} cmd={mcmd} field="note" placeholder="note" label="Note" readOnly={ro} /></span>
                  {m.escalated_at && m.status === "to_order" ? <span>· escalated</span> : m.alert_sent_at && m.status === "to_order" ? <span>· alerted {fmtWhen(m.alert_sent_at)}</span> : null}
                  <SourceTag source={m.source} />
                </span>
              </div>
              <div className="rowi__side">
                <MaterialStatusTag status={m.status} daysToOrder={days} />
                {!perms.materials ? null : m.status === "to_order" || m.status === "issue" ? (
                  <Do cmd={{ type: "material.status", id: m.id, status: "ordered" }}>{m.status === "issue" ? "Reordered" : "Mark ordered"}</Do>
                ) : m.status === "ordered" ? (
                  <Do cmd={{ type: "material.status", id: m.id, status: "received" }}>Mark received</Do>
                ) : null}
                {perms.materials ? <MenuButton label={`Actions for ${m.item}`} /> : null}
              </div>
            </div>
          );
        })}
        {perms.manage ? <QuickAdd cmd={{ type: "material.add", projectId: project.id, item: "" }} field="item" placeholder="Add a material" label="New material" /> : null}
        {!list.length && !perms.manage ? <div className="empty">No materials yet.</div> : null}
      </div>
    </section>
  );
}
