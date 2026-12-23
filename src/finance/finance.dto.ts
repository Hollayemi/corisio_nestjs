import { Type } from "class-transformer";
import { IsEnum, IsInt, IsNumber, IsOptional, IsString, Length, Matches, Max, Min } from "class-validator";
import { PayoutStatus } from "../generated/prisma/enums.js";

export class RequestPayoutDto {
  /** Naira, at most 2 decimals. The server re-checks it against the real balance. */
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.01) @Max(1_000_000_000)
  amount: number;

  /** One per attempt (a UUID from the browser): a retry or double click returns the same payout. */
  @IsString() @Length(8, 64) @Matches(/^[A-Za-z0-9-]+$/)
  clientRequestId: string;
}

export class BankAccountDto {
  @IsString() @Matches(/^[0-9A-Za-z-]{2,12}$/, { message: "Invalid bank" })
  bankCode: string;

  @IsString() @Matches(/^\d{10}$/, { message: "Account number must be 10 digits" })
  accountNumber: string;
}

export class PayoutListQueryDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100000)
  page?: number = 1;

  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100)
  perPage?: number = 10;

  @IsOptional() @IsEnum(PayoutStatus)
  status?: PayoutStatus;
}
