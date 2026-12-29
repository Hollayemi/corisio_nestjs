import { Type } from "class-transformer";
import { IsInt, IsOptional, IsString, Max, MaxLength, Min, NotEquals } from "class-validator";

export class AdjustStockDto {
  /** Added to the stock; negative takes away. */
  @Type(() => Number) @IsInt() @NotEquals(0) @Min(-1_000_000) @Max(1_000_000)
  delta: number;

  @IsString() @MaxLength(100)
  reason: string;

  @IsOptional() @IsString() @MaxLength(100)
  reference?: string;
}
