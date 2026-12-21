import { IsEnum, IsOptional } from "class-validator";
import { AdminOrderPeriod } from "../../orders/dto/list-admin-orders.dto.js";

export class GetOverviewDto {
  @IsOptional()
  @IsEnum(AdminOrderPeriod)
  period?: AdminOrderPeriod;
}