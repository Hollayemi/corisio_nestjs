import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { SendPayload, SendResult } from "./channel.interface.js";
import { EmailSender, postEmail } from "../email/email-sender.js";
import { DEFAULT_SUBJECT, SUPPORT_EMAIL, toHtml, toPlainText } from "../email/email-template.js";

/** Brevo's transactional email API. BREVO_FROM must be a sender verified in Brevo. */
@Injectable()
export class EmailBrevoAdapter extends EmailSender {
  private readonly logger = new Logger(EmailBrevoAdapter.name);
  private readonly apiKey: string;
  private readonly fromAddress: string;
  private readonly fromName: string;

  constructor(config: ConfigService) {
    super();
    this.apiKey = config.get<string>("BREVO_API_KEY") ?? "";
    this.fromAddress = config.get<string>("BREVO_FROM") ?? "";
    this.fromName = config.get<string>("BREVO_FROM_NAME") || "Corisio";
    if (!this.isConfigured()) {
      this.logger.warn("Brevo not configured. Set BREVO_API_KEY and BREVO_FROM.");
    }
  }

  isConfigured(): boolean {
    return this.apiKey !== "" && this.fromAddress !== "";
  }

  async send(payload: SendPayload): Promise<SendResult> {
    if (!this.isConfigured()) return { ok: false, error: "Email adapter not configured" };

    const res = await postEmail(
      "https://api.brevo.com/v3/smtp/email",
      { "api-key": this.apiKey },
      {
        sender: { email: this.fromAddress, name: this.fromName },
        to: [{ email: payload.to }],
        replyTo: { email: SUPPORT_EMAIL, name: "Luxol Support" },
        subject: payload.subject ?? DEFAULT_SUBJECT,
        htmlContent: toHtml(payload),
        textContent: toPlainText(payload),
      },
    );
    if (res.ok === false) {
      this.logger.error(`Brevo send failed: ${res.error}`);
      return res;
    }
    return { ok: true, providerRef: res.data?.messageId };
  }
}
