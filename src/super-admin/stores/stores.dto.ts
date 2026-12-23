import { Type } from "class-transformer";
import { IsIn, IsNumber, IsOptional, IsString, Max, MaxLength, Min, MinLength } from "class-validator";

export class ReviewDocumentDto {
  @IsIn(["approved", "changes_requested"])
  decision: "approved" | "changes_requested";

  /** Required (min 5 chars) when asking for changes: shown to the owner. */
  @IsOptional() @IsString() @MaxLength(500)
  note?: string;
}

export class RequestInfoDto {
  @IsString() @MinLength(5) @MaxLength(1000)
  note: string;
}

export class CommissionDto {
  /** 0-100 with at most 2 decimals; null goes back to the platform rate. The key must be present. */
  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(100)
  percent: number | null;

  @IsString() @MinLength(5) @MaxLength(500)
  reason: string;
}
