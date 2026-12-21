import { IsOptional, IsString, MaxLength, MinLength } from "class-validator";

/** Body for PATCH .../:id/status. The service checks `status` against that resource's own set. */
export class StatusChangeDto {
  @IsString() @MaxLength(30)
  status: string;

  /** Required (min 5 chars) when the change hurts someone: suspend, block, reject. */
  @IsOptional() @IsString() @MaxLength(500)
  reason?: string;
}

export class ReasonDto {
  @IsString() @MinLength(5) @MaxLength(500)
  reason: string;
}
