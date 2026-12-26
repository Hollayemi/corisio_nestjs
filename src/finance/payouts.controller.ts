import { StoreWritableGuard } from "../auth/guards/store-writable.guard.js";
import { Body, Controller, Get, Param, Post, Put, Query, UseGuards } from "@nestjs/common";
import { JwtAuthGuard } from "../auth/guards/jwt-auth.guard.js";
import type { AuthUser } from "../auth/auth.types.js";
import { CurrentUser } from "../common/decorator/current-user.decorator.js";
import { BankAccountDto, PayoutListQueryDto, RequestPayoutDto } from "./finance.dto.js";
import { PayoutsService } from "./payouts.service.js";

/** Store owner: earnings, withdrawals and the payout bank account. Every route checks store membership. */
@UseGuards(JwtAuthGuard, StoreWritableGuard)
@Controller()
export class PayoutsController {
  constructor(private payouts: PayoutsService) {}

  @Get("stores/:storeId/payouts/summary")
  async summary(@CurrentUser() u: AuthUser, @Param("storeId") storeId: string) {
    return { message: "OK", data: await this.payouts.summary(u.id, storeId) };
  }

  @Get("stores/:storeId/payouts/earnings")
  async earnings(@CurrentUser() u: AuthUser, @Param("storeId") storeId: string, @Query() q: PayoutListQueryDto) {
    return { message: "OK", data: await this.payouts.listEarnings(u.id, storeId, q) };
  }

  @Get("stores/:storeId/payouts")
  async list(@CurrentUser() u: AuthUser, @Param("storeId") storeId: string, @Query() q: PayoutListQueryDto) {
    return { message: "OK", data: await this.payouts.listPayouts(u.id, storeId, q) };
  }

  @Post("stores/:storeId/payouts")
  async request(@CurrentUser() u: AuthUser, @Param("storeId") storeId: string, @Body() dto: RequestPayoutDto) {
    return { message: "Withdrawal requested", data: await this.payouts.requestPayout(u.id, storeId, dto) };
  }

  @Post("stores/:storeId/payouts/bank-account/resolve")
  async resolve(@CurrentUser() u: AuthUser, @Param("storeId") storeId: string, @Body() dto: BankAccountDto) {
    return { message: "OK", data: await this.payouts.resolveAccount(u.id, storeId, dto) };
  }

  @Put("stores/:storeId/payouts/bank-account")
  async saveBank(@CurrentUser() u: AuthUser, @Param("storeId") storeId: string, @Body() dto: BankAccountDto) {
    return { message: "Bank account saved", data: await this.payouts.saveBankAccount(u.id, storeId, dto) };
  }

  @Get("payouts/banks")
  async banks() {
    return { message: "OK", data: await this.payouts.banksList() };
  }
}
