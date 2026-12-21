import { IsIn, IsOptional, Matches } from "class-validator";

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export class SAOverviewQueryDto {
  @IsOptional() @IsIn(["today", "7d", "30d", "90d", "year", "custom"])
  period: "today" | "7d" | "30d" | "90d" | "year" | "custom" = "30d";

  /** Only for period=custom. YYYY-MM-DD, Africa/Lagos days. */
  @IsOptional() @Matches(DATE)
  from?: string;

  @IsOptional() @Matches(DATE)
  to?: string;
}
