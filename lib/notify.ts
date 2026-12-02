import "server-only";
import { db } from "./db";
import { whatsapp, type Button } from "./messaging";
import type { Person, Role } from "./types";

export interface NotifyResult {
  status: "sent" | "skipped" | "failed";
  error?: string;
}

type Reachable = Pick<Person, "id" | "name"> & Partial<Pick<Person, "whatsapp_id" | "whatsapp_last_in">>;

/** WhatsApp lets Tensor write freely for 24 hours after the person's last message; keep a margin. */
const WINDOW_MS = 23.5 * 3_600_000;

export function whatsappOpen(p: Partial<Pick<Person, "whatsapp_id" | "whatsapp_last_in">>): boolean {
  return !!p.whatsapp_id && !!p.whatsapp_last_in && Date.now() - Date.parse(p.whatsapp_last_in) < WINDOW_MS;
}

/** Why a message can't go out right now, or null when it can. */
export function unreachable(p: Reachable): string | null {
  if (!whatsapp.configured()) return "WhatsApp is not set up on the server yet";
  if (!p.whatsapp_id) return `${p.name} has not connected WhatsApp`;
  if (!whatsappOpen(p)) return `${p.name} has not messaged Tensor in the last 24 hours; WhatsApp only allows replies within that window`;
  return null;
}

/** Send a message to a person and log it. Unreachable people are logged as skipped, so the office can see what would have gone out. */
export async function notifyPerson(
  person: Reachable,
  kind: string,
  body: string,
  opts: { projectId?: string | null; buttons?: Button[][]; photoUrl?: string | null } = {},
): Promise<NotifyResult> {
  const reason = unreachable(person);
  let result: NotifyResult;
  if (reason) {
    result = { status: "skipped", error: reason };
  } else {
    const to = person.whatsapp_id!;
    const sent = opts.photoUrl
      ? await whatsapp.sendPhoto(to, opts.photoUrl, body.slice(0, 1000))
      : await whatsapp.sendText(to, body, opts.buttons);
    // A photo can fail (e.g. expired URL); fall back to text so the message still lands.
    const final = !sent.ok && opts.photoUrl ? await whatsapp.sendText(to, body, opts.buttons) : sent;
    result = final.ok ? { status: "sent" } : { status: "failed", error: final.error };
  }
  await db().from("notifications").insert({
    person_id: person.id,
    project_id: opts.projectId ?? null,
    kind,
    body,
    channel: "whatsapp",
    status: result.status,
    error: result.error ?? null,
  });
  return result;
}

export async function peopleByRole(role: Role): Promise<Person[]> {
  const { data } = await db().from("people").select("*").eq("role", role).order("name");
  return (data ?? []) as Person[];
}

export async function notifyRole(
  role: Role,
  kind: string,
  body: string,
  opts: { projectId?: string | null; buttons?: Button[][]; photoUrl?: string | null } = {},
): Promise<NotifyResult[]> {
  const people = await peopleByRole(role);
  return Promise.all(people.map((p) => notifyPerson(p, kind, body, opts)));
}
