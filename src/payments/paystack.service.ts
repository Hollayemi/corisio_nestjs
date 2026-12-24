import { BadRequestException, Injectable, Logger } from "@nestjs/common";
import axios, { AxiosInstance } from "axios";

interface InitializeParams {
  email: string;
  amountKobo: number;   // Paystack expects the smallest currency unit
  reference: string;
  callbackUrl?: string;
  metadata?: Record<string, unknown>;
}

interface InitializeResult {
  authorizationUrl: string;
  accessCode: string;
  reference: string;
}

interface VerifyResult {
  status: "success" | "failed" | "abandoned" | "ongoing" | "pending";
  reference: string;
  amountKobo: number;
  currency: string;
  channel: string;
  paidAt: string | null;
  customerEmail: string;
  metadata: Record<string, unknown>;
  raw: any;
}

@Injectable()
export class PaystackService {
  private readonly logger = new Logger(PaystackService.name);
  private readonly http: AxiosInstance;
  private readonly secret: string;
  constructor() {

    this.secret = process.env.PAYSTACK_SECRET_KEY ?? "";
    if (!this.secret) {
      this.logger.warn("PAYSTACK_SECRET_KEY is not set — payments will fail");
    }
    this.http = axios.create({
      baseURL: "https://api.paystack.co",
      headers: {
        Authorization: `Bearer ${this.secret}`,
        "Content-Type": "application/json",
      },
      timeout: 15_000,
    });
  }

  async initialize(params: InitializeParams): Promise<InitializeResult> {
    const res = await this.http.post("/transaction/initialize", {
      email: params.email,
      amount: params.amountKobo,
      reference: params.reference,
      callback_url: params.callbackUrl,
      metadata: params.metadata,
    });

    if (!res.data?.status) {
      throw new BadRequestException(
        res.data?.message ?? "Paystack init failed",
      );
    }

    return {
      authorizationUrl: res.data.data.authorization_url,
      accessCode: res.data.data.access_code,
      reference: res.data.data.reference,
    };
  }

  // ─── Banks (for withdrawals) ─────────────────────────────

  /** Nigerian banks Paystack can pay out to. */
  async listBanks(): Promise<{ code: string; name: string }[]> {
    const res = await this.http.get("/bank", { params: { country: "nigeria", perPage: 200, currency: "NGN" } });
    if (!res.data?.status) throw new BadRequestException(res.data?.message ?? "Couldn't load banks");
    return (res.data.data as { code: string; name: string; active?: boolean }[])
      .filter((b) => b.active !== false)
      .map((b) => ({ code: String(b.code), name: b.name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /** The name a bank has on file for an account number, or null if the account doesn't exist. */
  async resolveAccount(accountNumber: string, bankCode: string): Promise<{ accountName: string } | null> {
    try {
      const res = await this.http.get("/bank/resolve", {
        // Paystack test keys only resolve a limited number of real accounts, so test mode
        // uses its test bank. Live keys always check the account the store entered.
        params: this.secret.startsWith("sk_test_")
          ? { account_number: "0000000000", bank_code: "001" }
          : { account_number: accountNumber, bank_code: bankCode },
      });
      const name = res.data?.data?.account_name;
      return res.data?.status && name ? { accountName: String(name) } : null;
    } catch (err) {
      if (axios.isAxiosError(err) && err.response && err.response.status < 500) return null;
      throw err;
    }
  }


  async verify(reference: string): Promise<VerifyResult> {
    const res = await this.http.get(
      `/transaction/verify/${encodeURIComponent(reference)}`,
    );
    if (!res.data?.status) {
      throw new BadRequestException(
        res.data?.message ?? "Paystack verify failed",
      );
    }

    const d = res.data.data;
    return {
      status: d.status,
      reference: d.reference,
      amountKobo: d.amount,
      currency: d.currency,
      channel: d.channel,
      paidAt: d.paid_at ?? d.paidAt ?? null,
      customerEmail: d.customer?.email ?? "",
      metadata: d.metadata ?? {},
      raw: d,
    };
  }

  /**
   * Sends a payment back to the customer. Paystack refuses to refund more than was paid,
   * and answers 409 if our reference was already used, so repeating a call is safe.
   */
  async refund(reference: string, amountKobo: number, refundReference: string): Promise<{ status: string }> {
    const res = await this.http.post("/refund", { transaction: reference, amount: amountKobo, reference: refundReference });
    if (!res.data?.status) throw new BadRequestException(res.data?.message ?? "Paystack refund failed");
    return { status: String(res.data.data.status) };
  }

  async findRefund(refundReference: string): Promise<{ status: string } | null> {
    const res = await this.http.get("/refund", { params: { reference: refundReference } });
    const rows: any[] = Array.isArray(res.data?.data) ? res.data.data : [];
    const row = rows.find((r) => [r.refund_reference, r.reference].includes(refundReference)) ?? (rows.length === 1 ? rows[0] : null);
    return row ? { status: String(row.status) } : null;
  }
}
