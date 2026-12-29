import type {
  NotificationChannelAdapter,
  SendPayload,
  SendResult,
} from "../channels/channel.interface.js";

/** The email provider in use. Inject this; EMAIL_PROVIDER decides which one it is. */
export abstract class EmailSender implements NotificationChannelAdapter {
  readonly kind = "EMAIL" as const;
  abstract isConfigured(): boolean;
  abstract send(payload: SendPayload): Promise<SendResult>;
}

/** POSTs JSON to a mail API. Never throws: a failed email must not fail the request behind it. */
export async function postEmail(
  url: string,
  headers: Record<string, string>,
  body: unknown,
): Promise<{ ok: true; data: any } | { ok: false; error: string }> {
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json", ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    const text = await res.text();
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}: ${text.slice(0, 500)}` };
    let data: unknown = {};
    try {
      data = JSON.parse(text);
    } catch {
      // accepted, with no JSON to read a reference from
    }
    return { ok: true, data };
  } catch (err: any) {
    return { ok: false, error: err?.message ?? "Email send failed" };
  }
}
