/** Refuse to start with a configuration that would fail (or be unsafe) later. */
export function validateEnv(env: Record<string, unknown>): Record<string, unknown> {
  const get = (k: string) => String(env[k] ?? "").trim();
  const production = get("NODE_ENV") === "production";
  const problems: string[] = [];

  const required = ["DATABASE_URL", "JWT_SECRET"];
  if (production) {
    required.push(
      "API_URL",
      "FRONTEND_URL",
      "FRONT_PROXY_SECRET",
      "PAYSTACK_SECRET_KEY",
      "PAYOUT_ENCRYPTION_KEY",
      "CLOUDINARY_CLOUD_NAME",
      "CLOUDINARY_API_KEY",
      "CLOUDINARY_API_SECRET",
    );
  }
  const email = get("EMAIL_PROVIDER").toLowerCase() || "zoho";
  if (email !== "zoho" && email !== "brevo") {
    problems.push('EMAIL_PROVIDER must be "zoho" or "brevo"');
  } else if (production && email === "brevo") {
    required.push("BREVO_API_KEY", "BREVO_FROM");
  } else if (production) {
    // Zoho sends over its API with a key, or over SMTP with a user and password
    required.push("ZOHO_FROM");
    if (!get("ZOHO_API_KEY")) required.push("ZOHO_SMTP_USER", "ZOHO_SMTP_PASS");
  }
  for (const key of required) if (!get(key)) problems.push(`${key} is missing`);

  if (production) {
    for (const key of ["JWT_SECRET", "FRONT_PROXY_SECRET"]) {
      if (get(key) && get(key).length < 32) problems.push(`${key} must be at least 32 characters`);
    }
  }

  const payoutKey = get("PAYOUT_ENCRYPTION_KEY");
  if (payoutKey) {
    const bytes = /^[0-9a-fA-F]{64}$/.test(payoutKey) ? 32 : Buffer.from(payoutKey, "base64").length;
    if (bytes !== 32) problems.push("PAYOUT_ENCRYPTION_KEY must be 32 bytes (64 hex characters or base64)");
  }

  if (problems.length) {
    throw new Error(`Invalid environment:\n  - ${problems.join("\n  - ")}`);
  }
  return env;
}
