import { db } from "@/lib/db";
import { requirePage, MANAGERS } from "@/lib/auth";
import { fmtWhen } from "@/lib/dates";
import { channel } from "@/lib/messaging";
import { ROLES, type Person, type Project, type Role } from "@/lib/types";
import { Flash, StatusTag } from "@/components/ui";
import { CopyLink } from "@/components/CopyLink";
import { Icon } from "@/components/Icon";
import { deletePersonAction, newLinkCodeAction, savePersonAction, testMessageAction, unlinkPersonAction } from "../actions";
import { LoginPanel } from "./LoginPanel";
import { whatsappNumber } from "@/lib/messaging/whatsapp";
import { whatsappOpen } from "@/lib/notify";
import { menu } from "@/lib/commands";
import { MenuButton } from "@/components/Workbench";
import { Edit } from "@/components/Edit";

export const metadata = { title: "People" };

const ROLE_WORD: Record<Role, string> = {
  coordinator: "Office coordinator",
  head: "Head",
  procurement: "Procurement",
  supervisor: "Supervisor",
  doctor: "Doctor",
};

const ROLE_JOB: Record<Role, string> = {
  coordinator: "Plans projects, reviews site updates, sends the doctor's report",
  head: "Sees exceptions; gets escalations and issues on WhatsApp",
  procurement: "Gets order alerts and broken-delivery messages; marks orders",
  supervisor: "Sends photos, notes and voice notes from site on WhatsApp",
  doctor: "Gets the evening site report; answers decisions",
};

type Row = Person & { pass_hash?: string | null };

export default async function PeoplePage({ searchParams }: { searchParams: Promise<{ msg?: string; edit?: string }> }) {
  await requirePage(...MANAGERS);
  const { msg, edit } = await searchParams;
  const sb = db();
  const [pr, prj] = await Promise.all([
    sb.from("people").select("*").order("role").order("name"),
    sb.from("projects").select("id, code, name, city, supervisor_id, doctor_id").neq("status", "closed").order("code"),
  ]);
  const people = (pr.data ?? []) as Row[];
  const projects = (prj.data ?? []) as Pick<Project, "id" | "code" | "name" | "city" | "supervisor_id" | "doctor_id">[];
  const sitesOf = (p: Person) => projects.filter((x) => (p.role === "supervisor" && x.supervisor_id === p.id) || (p.role === "doctor" && x.doctor_id === p.id));
  const ch = channel();
  const number = whatsappNumber();
  const editing = people.find((p) => p.id === edit);
  const editingSites = editing ? sitesOf(editing).map((x) => x.id) : [];
  const editingLink = editing ? ch.linkUrl(editing.link_code) : null;

  return (
    <main className="page">
      {msg ? <Flash>{msg}</Flash> : null}
      <div className="page-head">
        <div className="page-head__text">
          <h1 className="tn-title">People</h1>
          <p className="tn-muted">Everyone who sends or gets messages from Tensor.</p>
        </div>
      </div>

      <details className="card more" style={{ marginBottom: 16 }} open={people.length < 3}>
        <summary>How to add someone</summary>
        <ol className="stack-2" style={{ margin: "8px 0 0", paddingLeft: 20 }}>
          <li><span className="tn-body-strong">Add them here</span> with their role. For a supervisor or doctor, tick their sites: that makes them the site&apos;s supervisor or doctor.</li>
          <li><span className="tn-body-strong">Send them their WhatsApp link</span> (by SMS, or forward it on WhatsApp). Tapping it opens a chat with Tensor{number ? ` (+${number})` : ""} with <span className="tn-data">START</span> and their code typed in; they just press send. Each code works once.</li>
          <li><span className="tn-body-strong">Optional: give them a web login</span> if they want to use Tensor in a browser too. Supervisors and doctors don&apos;t need one.</li>
        </ol>
        <p className="tn-caption" style={{ marginTop: 8 }}>
          WhatsApp lets Tensor write to someone only within 24 hours of their last message to it (more needs paid message templates). Supervisors and doctors message Tensor anyway, so they are covered. Anything Tensor could not send is listed under Settings → Messages as “Not sent”.
        </p>
      </details>

      <div className="split">
        <div className="rows">
          {ROLES.map((role) => {
            const list = people.filter((p) => p.role === role);
            if (!list.length) return null;
            return (
              <div key={role} style={{ display: "contents" }}>
                <div className="rows__group">
                  <span className="tn-body-strong">{ROLE_WORD[role]}</span>
                  <span className="tn-caption">{ROLE_JOB[role]}</span>
                </div>
                {list.map((p) => {
                  const sites = sitesOf(p);
                  return (
                    <div key={p.id} className={`rowi${p.id === edit ? " rowi--selected" : ""}`} data-menu={menu(p.name, [
                      { label: "Edit", icon: "settings", href: `/people?edit=${p.id}` },
                      { label: "Rename", icon: "text", edit: "name" },
                      p.phone ? { label: `Call ${p.phone}`, icon: "phone", href: `tel:${p.phone.replace(/\s/g, "")}` } : { label: "Add a phone number", icon: "phone", edit: "phone" },
                      { sep: true },
                      p.whatsapp_id ? { label: "Send a test message", icon: "send", command: { type: "person.test", id: p.id }, disabled: !whatsappOpen(p) } : null,
                      !p.whatsapp_id && ch.linkUrl(p.link_code) ? { label: "Copy their WhatsApp link", icon: "copy", copy: ch.linkUrl(p.link_code)! } : null,
                      !p.whatsapp_id ? { label: "Copy their code", icon: "copy", copy: `START ${p.link_code}` } : null,
                      p.whatsapp_id ? { label: "Disconnect WhatsApp", icon: "x", danger: true, confirm: true, command: { type: "person.unlink", id: p.id } } : null,
                    ])}>
                      <div className="rowi__main">
                        <span className="rowi__title"><Edit value={p.name} cmd={{ type: "person.patch", id: p.id, patch: {} }} field="name" label="Name" /></span>
                        <span className="rowi__meta">
                          {p.whatsapp_id ? <StatusTag icon="send">On WhatsApp</StatusTag> : <StatusTag tone="attention" icon="phone">WhatsApp not connected</StatusTag>}
                          {!p.phone ? <span>· <Edit value="" cmd={{ type: "person.patch", id: p.id, patch: {} }} field="phone" placeholder="add phone" label="Phone" /></span> : null}
                          {p.pass_hash ? <span>· web login <span className="tn-data">{p.username}</span></span> : null}
                          {role === "supervisor" || role === "doctor" ? (
                            <span>· {sites.length ? `${role === "doctor" ? "Doctor" : "Supervisor"} of ${sites.map((s) => s.city).join(", ")}` : "No site yet"}</span>
                          ) : null}
                        </span>
                      </div>
                      <div className="rowi__side">
                        {p.phone ? <a className="tn-btn tn-btn--quiet" href={`tel:${p.phone.replace(/\s/g, "")}`}><Icon name="phone" />Call</a> : null}
                        <a className="tn-btn" href={`/people?edit=${p.id}`}>{p.whatsapp_id ? "Edit" : "Edit · link"}</a>
                        <MenuButton label={`Actions for ${p.name}`} />
                      </div>
                    </div>
                  );
                })}
              </div>
            );
          })}
          {!people.length ? <div className="empty">Nobody yet. Add the office coordinator first.</div> : null}
        </div>

        <aside className="stack-4">
          <div className="card">
            <form action={savePersonAction} className="form" key={editing?.id ?? "new"}>
              <h2 className="tn-heading">{editing ? editing.name : "Add a person"}</h2>
              {editing ? <input type="hidden" name="id" value={editing.id} /> : null}
              <label className="tn-field">
                <span className="tn-label">Name</span>
                <input className="tn-input" name="name" required defaultValue={editing?.name} placeholder="Name or title" />
              </label>
              <label className="tn-field">
                <span className="tn-label">Role</span>
                <select className="tn-input" name="role" defaultValue={editing?.role ?? "supervisor"}>
                  {ROLES.map((r) => <option key={r} value={r}>{ROLE_WORD[r]}</option>)}
                </select>
              </label>
              <label className="tn-field">
                <span className="tn-label">Phone (optional)</span>
                <input className="tn-input" name="phone" inputMode="tel" defaultValue={editing?.phone ?? ""} placeholder="+91 98100 00000" />
                <span className="tn-help">For the Call button and for sending the report from your own WhatsApp. Tensor messages go to the number they connect with.</span>
              </label>
              {projects.length ? (
                <fieldset className="stack-2" style={{ border: 0, padding: 0, margin: 0 }}>
                  <legend className="tn-label" style={{ marginBottom: 8 }}>Sites (supervisors and doctors)</legend>
                  {projects.map((x) => (
                    <label key={x.id} className="check">
                      <input type="checkbox" name="sites" value={x.id} defaultChecked={editingSites.includes(x.id)} />
                      <span>{x.city} · {x.name} <span className="tn-data tn-muted">{x.code}</span></span>
                    </label>
                  ))}
                  <span className="tn-help">A site has one supervisor and one doctor; ticking a site here replaces whoever had it.</span>
                </fieldset>
              ) : null}
              <div className="tn-row">
                <button className="tn-btn tn-btn--primary"><Icon name="check" />{editing ? "Save" : "Add person"}</button>
                {editing ? <a className="tn-btn tn-btn--quiet" href="/people">Close</a> : null}
              </div>
            </form>
          </div>

          {editing ? (
            <div className="card stack-4">
              <h3 className="tn-heading">WhatsApp</h3>
              {editing.whatsapp_id ? (
                <>
                  <p className="tn-muted">
                    Connected as <span className="tn-data">+{editing.whatsapp_id}</span>.{" "}
                    {editing.whatsapp_last_in ? `Last message to Tensor ${fmtWhen(editing.whatsapp_last_in)}. ` : ""}
                    {whatsappOpen(editing) ? "Tensor can message them until 24 hours after that." : "Tensor can reply again once they next send a message."}
                  </p>
                  <div className="tn-row">
                    {whatsappOpen(editing) ? <form action={testMessageAction}><input type="hidden" name="id" value={editing.id} /><button className="tn-btn"><Icon name="send" />Send a test</button></form> : null}
                    <form action={unlinkPersonAction}><input type="hidden" name="id" value={editing.id} /><button className="tn-btn tn-btn--quiet">Disconnect</button></form>
                  </div>
                </>
              ) : (
                <>
                  <p className="tn-muted">Send {editing.name} this link. Tapping it opens WhatsApp with their code typed in; they press send and are connected.</p>
                  {editingLink ? <CopyLink value={editingLink} label={`WhatsApp link for ${editing.name}`} /> : <p className="tn-caption">WhatsApp is not set up on the server yet.</p>}
                  <p className="tn-caption">Or they send <span className="tn-data">START {editing.link_code}</span> to {number ? `+${number}` : "Tensor's WhatsApp number"}.</p>
                  <form action={newLinkCodeAction}><input type="hidden" name="id" value={editing.id} /><button className="tn-btn tn-btn--quiet"><Icon name="refresh" />Make a new link</button></form>
                </>
              )}
            </div>
          ) : null}

          {editing ? (
            <div className="card">
              <LoginPanel
                key={editing.id}
                id={editing.id}
                name={editing.name}
                username={editing.username ?? null}
                hasLogin={!!editing.pass_hash}
                lastLogin={editing.last_login_at ? fmtWhen(editing.last_login_at) : null}
                linked={whatsappOpen(editing)}
              />
              <form action={deletePersonAction} className="tn-row" style={{ borderTop: "1px solid var(--line)", paddingTop: 12, marginTop: 16 }}>
                <input type="hidden" name="id" value={editing.id} />
                <label className="check"><input type="checkbox" name="confirm" /><span>Yes, remove {editing.name}</span></label>
                <button className="tn-btn tn-btn--quiet">Remove</button>
              </form>
            </div>
          ) : null}
        </aside>
      </div>
    </main>
  );
}
