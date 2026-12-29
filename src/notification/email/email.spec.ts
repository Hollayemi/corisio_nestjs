import { afterEach, describe, expect, it, vi } from "vitest";
import { ConfigService } from "@nestjs/config";
import { createEmailSender } from "./email.module.js";
import { EmailZohoAdapter } from "../channels/email-zoho.adapter.js";
import { EmailBrevoAdapter } from "../channels/email-brevo.adapter.js";
import { validateEnv } from "../../common/config/env.validation.js";

const config = (env: Record<string, string>) => ({ get: (k: string) => env[k] }) as unknown as ConfigService;
const mail = { to: "ada@example.com", subject: "Hi", body: "Hello <Ada>", url: "https://example.com/x" };

function stubFetch(status: number, body: unknown) {
  const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status }));
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

afterEach(() => vi.unstubAllGlobals());

describe("email providers", () => {
  it("uses Zoho unless EMAIL_PROVIDER says brevo", () => {
    expect(createEmailSender(config({}))).toBeInstanceOf(EmailZohoAdapter);
    expect(createEmailSender(config({ EMAIL_PROVIDER: "brevo" }))).toBeInstanceOf(EmailBrevoAdapter);
    expect(() => createEmailSender(config({ EMAIL_PROVIDER: "sendgrid" }))).toThrow(/EMAIL_PROVIDER/);
  });

  it("sends through the Zoho API when a key is set", async () => {
    const fetch = stubFetch(201, { request_id: "r1" });
    const sender = createEmailSender(config({ ZOHO_API_KEY: "Zoho-enczapikey abc", ZOHO_FROM: "no-reply@x.ng" }));

    expect(await sender.send(mail)).toEqual({ ok: true, providerRef: "r1" });
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe("https://api.zeptomail.com/v1.1/email");
    expect(init.headers.Authorization).toBe("Zoho-enczapikey abc");
    const body = JSON.parse(init.body);
    expect(body.to).toEqual([{ email_address: { address: "ada@example.com" } }]);
    expect(body.htmlbody).toContain("Hello &lt;Ada&gt;");
  });

  it("sends through Brevo", async () => {
    const fetch = stubFetch(201, { messageId: "m1" });
    const sender = createEmailSender(
      config({ EMAIL_PROVIDER: "brevo", BREVO_API_KEY: "key", BREVO_FROM: "no-reply@x.ng" }),
    );

    expect(await sender.send(mail)).toEqual({ ok: true, providerRef: "m1" });
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe("https://api.brevo.com/v3/smtp/email");
    expect(init.headers["api-key"]).toBe("key");
    expect(JSON.parse(init.body).sender.email).toBe("no-reply@x.ng");
  });

  it("reports a refusal or a network failure instead of throwing", async () => {
    const sender = createEmailSender(config({ ZOHO_API_KEY: "abc", ZOHO_FROM: "no-reply@x.ng" }));
    stubFetch(401, { error: "bad token" });
    expect(await sender.send(mail)).toMatchObject({ ok: false, error: expect.stringContaining("401") });
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    expect(await sender.send(mail)).toEqual({ ok: false, error: "offline" });
  });

  it("requires the chosen provider's settings in production", () => {
    const base = { NODE_ENV: "production" };
    expect(() => validateEnv({ ...base, EMAIL_PROVIDER: "brevo" })).toThrow(/BREVO_API_KEY/);
    expect(() => validateEnv({ ...base, ZOHO_API_KEY: "abc" })).not.toThrow(/ZOHO_SMTP_USER/);
    expect(() => validateEnv(base)).toThrow(/ZOHO_SMTP_USER/);
  });
});
