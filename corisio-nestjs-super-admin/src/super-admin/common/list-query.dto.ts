import { Type } from "class-transformer";
import { IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min } from "class-validator";

const DATE = /^\d{4}-\d{2}-\d{2}(T[\d:.+Z-]+)?$/;

/** Query string shared by every /super-admin list endpoint. Always server-paginated. */
export class SAListQueryDto {
  /** Free text; each resource decides which columns it matches. */
  @IsOptional() @IsString() @MaxLength(100)
  search?: string;

  /** Lowercase status the frontend shows (e.g. "pending", "approved"). Each resource validates its own set. */
  @IsOptional() @IsString() @MaxLength(30)
  status?: string;

  @IsOptional() @Matches(DATE, { message: "from must be a date like 2026-12-31" })
  from?: string;

  @IsOptional() @Matches(DATE, { message: "to must be a date like 2026-12-31" })
  to?: string;

  /** "createdAt" or "-createdAt". Each resource allow-lists its sortable fields. */
  @IsOptional() @Matches(/^-?[A-Za-z]{2,20}$/)
  sort?: string;

  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100000)
  page?: number = 1;

  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100)
  perPage?: number = 20;
}
