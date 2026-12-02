// Messaging contract. Features never call WhatsApp directly, so another provider can replace it.
import { whatsapp } from "./whatsapp";

export interface Button {
  text: string;
  /** Opaque payload returned when the button is tapped (≤ 200 characters). */
  data?: string;
  url?: string;
}

export interface SendResult {
  ok: boolean;
  messageId?: string;
  error?: string;
}

export interface DownloadedFile {
  bytes: ArrayBuffer;
  mime: string;
  ext: string;
}

export interface Channel {
  name: "whatsapp";
  /** False when credentials are missing; sends then become logged no-ops. */
  configured(): boolean;
  sendText(to: string, text: string, buttons?: Button[][]): Promise<SendResult>;
  sendPhoto(to: string, photoUrl: string, caption?: string): Promise<SendResult>;
  downloadFile(mediaId: string): Promise<DownloadedFile>;
  /** Link a person opens to connect their phone, e.g. wa.me/number?text=START CODE. */
  linkUrl(code: string): string | null;
}

export { whatsapp };

export function channel(): Channel {
  return whatsapp;
}
