import { Type } from "class-transformer";
import { IsString, Matches, MaxLength, ValidateNested, IsDefined } from "class-validator";

/**
 * The API sends requests to this address, so only the browsers' own push services are
 * accepted (Chrome, Firefox, Safari, Edge).
 */
export const PUSH_ENDPOINT =
  /^https:\/\/(fcm\.googleapis\.com|[a-z0-9.-]+\.push\.services\.mozilla\.com|[a-z0-9.-]*push\.apple\.com|[a-z0-9.-]+\.notify\.windows\.com)\//;

class PushKeysDto {
  @IsString() @MaxLength(200) p256dh: string;
  @IsString() @MaxLength(100) auth: string;
}

export class PushSubscriptionDto {
  @Matches(PUSH_ENDPOINT, { message: "Unsupported push service" })
  @MaxLength(1000)
  endpoint: string;

  @IsDefined()
  @ValidateNested()
  @Type(() => PushKeysDto)
  keys: PushKeysDto;
}

export class PushUnsubscribeDto {
  @IsString() @MaxLength(1000) endpoint: string;
}
