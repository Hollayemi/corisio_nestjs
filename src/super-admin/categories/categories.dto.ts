import { IsBoolean, IsOptional, IsString, MaxLength, MinLength } from "class-validator";

export class CreateSACategoryDto {
  @IsString() @MinLength(2) @MaxLength(80)
  name: string;

  /** null / omitted = top level */
  @IsOptional() @IsString() @MaxLength(40)
  parentId?: string | null;

  @IsOptional() @IsBoolean()
  active?: boolean;
}

export class UpdateSACategoryDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(80)
  name?: string;

  @IsOptional() @IsString() @MaxLength(40)
  parentId?: string | null;

  @IsOptional() @IsBoolean()
  active?: boolean;
}
