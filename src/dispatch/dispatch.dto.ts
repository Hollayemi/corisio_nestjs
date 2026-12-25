import { IsBoolean, IsEmail, IsIn, IsOptional, IsString, Length, Matches, MaxLength, MinLength } from "class-validator";

export const DISPATCH_VIEWS = ["open", "to_assign", "assigned", "out", "delivered"] as const;
export type DispatchView = (typeof DISPATCH_VIEWS)[number];

export class ListDispatchDto {
  @IsOptional()
  @IsIn(DISPATCH_VIEWS)
  view?: DispatchView;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  search?: string;
}

export class AssignRiderDto {
  @IsString()
  riderId: string;
}

export class ReasonDto {
  @IsString()
  @MinLength(5)
  @MaxLength(300)
  reason: string;
}

export class ConfirmDeliveryDto {
  @Matches(/^\d{6}$/, { message: "Enter the 6-digit code" })
  code: string;
}

export class CreateStaffDto {
  @IsString()
  @Length(2, 80)
  name: string;

  @IsEmail()
  email: string;

  @IsString()
  @Length(7, 20)
  phone: string;

  @IsString()
  @Length(8, 72)
  password: string;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  vehicle?: string;
}

export class UpdateRiderDto {
  @IsBoolean()
  isActive: boolean;
}
