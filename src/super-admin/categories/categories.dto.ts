import { IsBoolean, IsNumber, IsOptional, IsString, IsUrl, Max, MaxLength, Min, MinLength } from "class-validator";

export class CreateSACategoryDto {
  @IsString() @MinLength(2) @MaxLength(80)
  name: string;

  /** null / omitted = top level */
  @IsOptional() @IsString() @MaxLength(40)
  parentId?: string | null;

  @IsOptional() @IsBoolean()
  active?: boolean;

  /** A picture already uploaded through /upload */
  @IsOptional() @IsUrl({ protocols: ["https"], require_protocol: true }) @MaxLength(500)
  image?: string;

  /** Percent. null = use the parent's rate, else the platform rate. */
  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(100)
  commissionRate?: number | null;
}

export class UpdateSACategoryDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(80)
  name?: string;

  @IsOptional() @IsString() @MaxLength(40)
  parentId?: string | null;

  @IsOptional() @IsBoolean()
  active?: boolean;

  /** A picture already uploaded through /upload */
  @IsOptional() @IsUrl({ protocols: ["https"], require_protocol: true }) @MaxLength(500)
  image?: string;

  /** Percent. null = use the parent's rate, else the platform rate. */
  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(100)
  commissionRate?: number | null;
}
