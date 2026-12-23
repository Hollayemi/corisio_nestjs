import { BadGatewayException, BadRequestException, Injectable, Logger } from "@nestjs/common";
import { PaystackService } from "../payments/paystack.service.js";

const BANKS_TTL_MS = 12 * 60 * 60 * 1000;

@Injectable()
export class BankService {
  private readonly logger = new Logger(BankService.name);
  private cache: { at: number; banks: { code: string; name: string }[] } | null = null;

  constructor(private paystack: PaystackService) {}

  async banks() {
    if (this.cache && Date.now() - this.cache.at < BANKS_TTL_MS) return this.cache.banks;
    try {
      const banks = await this.paystack.listBanks();
      this.cache = { at: Date.now(), banks };
      return banks;
    } catch (err) {
      this.logger.warn(`Couldn't load banks: ${(err as Error).message}`);
      if (this.cache) return this.cache.banks; // stale beats nothing
      throw new BadGatewayException("Couldn't load the bank list. Try again in a moment.");
    }
  }

  /** Looks the account up with the bank. The result is the ONLY source of the account name we store. */
  async resolve(accountNumber: string, bankCode: string) {
    const bank = (await this.banks()).find((b) => b.code === bankCode);
    if (!bank) throw new BadRequestException("Choose a bank from the list");

    let found: { accountName: string } | null;
    try {
      found = await this.paystack.resolveAccount(accountNumber, bankCode);
    } catch (err) {
      this.logger.warn(`Account lookup failed: ${(err as Error).message}`);
      throw new BadGatewayException("Couldn't reach the bank to check this account. Try again in a moment.");
    }
    if (!found) throw new BadRequestException("We couldn't find an account with those details. Check the bank and number.");
    return { bankName: bank.name, accountName: found.accountName };
  }
}
