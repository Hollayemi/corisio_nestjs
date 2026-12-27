import { Type } from "class-transformer";
import { IsLatitude, IsLongitude, IsOptional, IsString, MaxLength, MinLength, ValidateNested, IsDefined } from "class-validator";

export class PointDto {
  @IsLatitude() lat!: number;
  @IsLongitude() lng!: number;
}

export class DestinationDto {
  @IsOptional() @IsLatitude() lat?: number;
  @IsOptional() @IsLongitude() lng?: number;

  /** Used when there are no coordinates */
  @IsOptional() @IsString() @MinLength(3) @MaxLength(200)
  address?: string;
}

export class RouteRequestDto {
  @IsDefined() @ValidateNested() @Type(() => PointDto)
  origin!: PointDto;

  @IsDefined() @ValidateNested() @Type(() => DestinationDto)
  destination!: DestinationDto;
}
