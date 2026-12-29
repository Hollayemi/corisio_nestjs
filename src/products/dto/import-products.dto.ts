import { IsIn, IsOptional } from "class-validator";

/** Form fields arrive as text. */
export class ImportProductsDto {
  @IsOptional() @IsIn(["true", "false"])
  dryRun?: string;

  @IsOptional() @IsIn(["true", "false"])
  publishWithoutImages?: string;
}
