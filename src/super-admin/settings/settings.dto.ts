import { Type } from "class-transformer";
import {
  ArrayNotEmpty, ArrayUnique, IsArray, IsIn, IsNumber, IsOptional, IsString, Max, MaxLength, Min, MinLength,
} from "class-validator";

export class UpdateSASettingsDto {
  /** Percentage of an order kept by Corisio, 0-100, max 2 decimals. Applies to NEW orders only. */
  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(100)
  commissionPercent?: number;

  /** Corisio's cut of each delivery fee paid to the dispatch company, 0-100. New orders only. */
  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(100)
  dispatchCommissionPercent?: number;

  @IsOptional() @IsIn(["immediate", "moderated"])
  productModeration?: "immediate" | "moderated";

  @IsOptional() @IsArray() @ArrayNotEmpty() @ArrayUnique() @IsIn(["pickup", "delivery"], { each: true })
  fulfilmentMethods?: ("pickup" | "delivery")[];

  /** null clears the minimum. */
  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0)
  minWithdrawal?: number | null;

  /** Only NGN is supported for now. */
  @IsOptional() @IsIn(["NGN"])
  currency?: string;

  /** Why the change was made. Required: it goes in the activity log. */
  @IsString() @MinLength(5) @MaxLength(500)
  reason: string;
}
