import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { ServiceUnavailableException } from "@nestjs/common";

/**
 * Bank account numbers are encrypted at rest (AES-256-GCM). The key comes from
 * PAYOUT_ENCRYPTION_KEY: 32 bytes, as 64 hex characters or base64. Without it, anything
 * that would store or read an account number refuses to run, instead of storing it in clear.
 */
function key(): Buffer {
  const raw = process.env.PAYOUT_ENCRYPTION_KEY?.trim();
  if (!raw) throw new ServiceUnavailableException("Payouts aren't configured yet");
  const buf = /^[0-9a-fA-F]{64}$/.test(raw) ? Buffer.from(raw, "hex") : Buffer.from(raw, "base64");
  if (buf.length !== 32) throw new ServiceUnavailableException("Payouts aren't configured correctly");
  return buf;
}

export function encryptSecret(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64"), cipher.getAuthTag().toString("base64"), data.toString("base64")].join(":");
}

export function decryptSecret(token: string): string {
  const [version, iv, tag, data] = token.split(":");
  if (version !== "v1" || !iv || !tag || !data) throw new Error("Unreadable encrypted value");
  const decipher = createDecipheriv("aes-256-gcm", key(), Buffer.from(iv, "base64"));
  decipher.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(data, "base64")), decipher.final()]).toString("utf8");
}

/** "0123456789" -> "******6789" (for lists and screens that must not show the number). */
export const maskAccount = (last4: string) => `******${last4}`;
