import { Global, Module } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { EmailSender } from "./email-sender.js";
import { EmailZohoAdapter } from "../channels/email-zoho.adapter.js";
import { EmailBrevoAdapter } from "../channels/email-brevo.adapter.js";

/** EMAIL_PROVIDER=zoho (default) or brevo. */
export function createEmailSender(config: ConfigService): EmailSender {
  const provider = (config.get<string>("EMAIL_PROVIDER") || "zoho").trim().toLowerCase();
  if (provider === "brevo") return new EmailBrevoAdapter(config);
  if (provider === "zoho") return new EmailZohoAdapter(config);
  throw new Error(`EMAIL_PROVIDER must be "zoho" or "brevo", not "${provider}"`);
}

@Global()
@Module({
  providers: [{ provide: EmailSender, inject: [ConfigService], useFactory: createEmailSender }],
  exports: [EmailSender],
})
export class EmailModule {}
