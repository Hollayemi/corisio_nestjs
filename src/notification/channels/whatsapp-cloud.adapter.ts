import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { toE164Digits } from "../../common/utils/phone.util.js";
import { NotificationChannelAdapter, SendPayload, SendResult } from "./channel.interface.js";
import type { WhatsappMessage } from "./whatsapp-templates.js";

/** Meta WhatsApp Cloud API. Docs: https://developers.facebook.com/docs/whatsapp/cloud-api */
@Injectable()
export class WhatsappCloudAdapter implements NotificationChannelAdapter {
  readonly kind = "WHATSAPP" as const;
  private readonly logger = new Logger(WhatsappCloudAdapter.name);

  constructor(private config: ConfigService) {}

  isConfigured(): boolean {
    return Boolean(
      this.config.get<string>("WHATSAPP_ACCESS_TOKEN") && this.config.get<string>("WHATSAPP_PHONE_NUMBER_ID"),
    );
  }

  async send(payload: SendPayload): Promise<SendResult> {
    const message = payload.metadata?.whatsapp as WhatsappMessage | undefined;
    if (!message) return { ok: false, error: "No WhatsApp template given" };
    const to = toE164Digits(payload.to);
    if (!to) return { ok: false, error: `Invalid phone number: ${payload.to}` };

    const version = this.config.get<string>("WHATSAPP_API_VERSION") || "v23.0";
    const phoneNumberId = this.config.get<string>("WHATSAPP_PHONE_NUMBER_ID");

    try {
      const res = await fetch(`https://graph.facebook.com/${version}/${phoneNumberId}/messages`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.config.get<string>("WHATSAPP_ACCESS_TOKEN")}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          messaging_product: "whatsapp",
          to,
          type: "template",
          template: {
            name: message.template,
            language: { code: this.config.get<string>("WHATSAPP_TEMPLATE_LANG") || "en" },
            components: [
              {
                type: "body",
                parameters: message.params.map((p) => ({ type: "text", text: p.replace(/\s+/g, " ").trim() || "-" })),
              },
            ],
          },
        }),
        signal: AbortSignal.timeout(10_000),
      });

      const json: any = await res.json().catch(() => ({}));
      if (!res.ok) {
        const error = json?.error?.message ?? `WhatsApp HTTP ${res.status}`;
        this.logger.error(`WhatsApp send failed (${message.template}): ${error}`);
        return { ok: false, error };
      }
      return { ok: true, providerRef: json?.messages?.[0]?.id };
    } catch (err: any) {
      this.logger.error(`WhatsApp network error: ${err?.message}`);
      return { ok: false, error: err?.message ?? "WhatsApp send failed" };
    }
  }
}
