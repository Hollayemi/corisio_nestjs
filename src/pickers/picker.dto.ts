import { IsEmail, IsOptional, IsString, Matches, MaxLength, MinLength } from "class-validator";

const PHONE = /^\+?[\d\s-]{10,18}$/;

export class CreatePickerDto {
  @IsString() @MinLength(2) @MaxLength(60)
  name: string;

  @Matches(PHONE, { message: "Enter a valid phone number" })
  phone: string;

  @IsEmail()
  email: string;
}

export class UpdatePickerDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(60)
  name?: string;

  @IsOptional() @Matches(PHONE, { message: "Enter a valid phone number" })
  phone?: string;

  @IsOptional() @IsEmail()
  email?: string;
}

export class SetOrderPickerDto {
  /** Omit to remove the picker and collect the order yourself. */
  @IsOptional() @IsString()
  pickerId?: string;
}

export class VerifyPickupDto {
  @Matches(/^\d{6}$/, { message: "The pickup code is 6 digits" })
  code: string;
}
