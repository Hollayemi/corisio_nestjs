import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import * as nodemailer from "nodemailer";
import type { Transporter } from "nodemailer";
import { SendPayload, SendResult } from "./channel.interface.js";
import { EmailSender, postEmail } from "../email/email-sender.js";
import {
  DEFAULT_SUBJECT,
  SUPPORT_EMAIL,
  UNSUBSCRIBE_HEADERS,
  toHtml,
  toPlainText,
} from "../email/email-template.js";

/**
 * Zoho, two ways:
 *  - ZOHO_API_KEY set: the ZeptoMail HTTP API (Zoho's transactional mail service).
 *  - otherwise: SMTP with ZOHO_SMTP_USER / ZOHO_SMTP_PASS.
 */
@Injectable()
export class EmailZohoAdapter extends EmailSender {
  private readonly logger = new Logger(EmailZohoAdapter.name);
  private transporter: Transporter | null = null;

  private readonly apiKey: string;
  private readonly apiUrl: string;
  private readonly fromAddress: string;
  private readonly fromName: string;

  constructor(config: ConfigService) {
    super();
    const host = config.get<string>("ZOHO_SMTP_HOST") || "smtp.zoho.com";
    const port = Number(config.get<string>("ZOHO_SMTP_PORT") || 465);
    const user = config.get<string>("ZOHO_SMTP_USER");
    const pass = config.get<string>("ZOHO_SMTP_PASS");
    const from = config.get<string>("ZOHO_FROM");

    // The console shows the token with its scheme in front; accept it either way.
    this.apiKey = (config.get<string>("ZOHO_API_KEY") ?? "").replace(/^Zoho-enczapikey\s+/i, "").trim();
    this.apiUrl = config.get<string>("ZOHO_API_URL") || "https://api.zeptomail.com/v1.1/email";
    this.fromAddress = from || user || "";
    this.fromName = config.get<string>("ZOHO_FROM_NAME") || "Corisio";

    if (this.apiKey) {
      if (!from) this.logger.warn("ZOHO_API_KEY is set but ZOHO_FROM is not; email is off.");
      return;
    }

    if (user && pass && from) {
      this.transporter = nodemailer.createTransport({
        host,
        port,
        secure: port === 465,
        auth: { user, pass },
        // Connection pooling — reuses connections, faster & less spammy
        pool: true,
        maxConnections: 3,
        maxMessages: 100,
        // Fail fast instead of hanging
        connectionTimeout: 10_000,
        greetingTimeout: 10_000,
        socketTimeout: 15_000,
        // Zoho requires TLS
        requireTLS: port === 587,
      });
    } else {
      this.logger.warn(
        "Zoho email not configured. Set ZOHO_API_KEY and ZOHO_FROM, or ZOHO_SMTP_USER, ZOHO_SMTP_PASS and ZOHO_FROM.",
      );
    }
  }

  isConfigured(): boolean {
    return this.apiKey ? this.fromAddress !== "" : this.transporter !== null;
  }

  async send(payload: SendPayload): Promise<SendResult> {
    if (!this.isConfigured()) {
      return { ok: false, error: "Email adapter not configured" };
    }
    const subject = payload.subject ?? DEFAULT_SUBJECT;
    this.logger.debug(`Sending email to ${payload.to} — ${subject}`);
    const result = this.transporter
      ? await this.sendSmtp(payload, subject)
      : await this.sendApi(payload, subject);
    if (result.ok === false) this.logger.error(`Zoho send failed: ${result.error}`);
    return result;
  }

  private async sendApi(payload: SendPayload, subject: string): Promise<SendResult> {
    const res = await postEmail(
      this.apiUrl,
      { Authorization: `Zoho-enczapikey ${this.apiKey}` },
      {
        from: { address: this.fromAddress, name: this.fromName },
        to: [{ email_address: { address: payload.to } }],
        reply_to: [{ address: SUPPORT_EMAIL, name: "Luxol Support" }],
        subject,
        htmlbody: toHtml(payload),
        textbody: toPlainText(payload),
      },
    );
    return res.ok === false ? res : { ok: true, providerRef: res.data?.request_id };
  }

  private async sendSmtp(payload: SendPayload, subject: string): Promise<SendResult> {
    try {
      const info = await this.transporter!.sendMail({
        from: `"${this.fromName}" <${this.fromAddress}>`,
        to: payload.to,
        replyTo: `"Luxol Support" <${SUPPORT_EMAIL}>`,
        subject,
        text: toPlainText(payload),
        html: toHtml(payload),
        headers: {
          // Helps Gmail recognize this as transactional
          "X-Entity-Ref-ID": (payload.metadata?.type as string) ?? "corisio-tx",
          // Required by Gmail/Yahoo bulk sender rules (2024+)
          ...UNSUBSCRIBE_HEADERS,
          // Distinguishes transactional from bulk
          Precedence: "transactional",
          "Auto-Submitted": "auto-generated",
        },
        // Zoho honors this
        messageId: `<${Date.now()}.${Math.random().toString(36).slice(2)}@luxol.ng>`,
      });
      return { ok: true, providerRef: info.messageId };
    } catch (err: any) {
      return { ok: false, error: err?.message ?? "Email send failed" };
    }
  }
}
