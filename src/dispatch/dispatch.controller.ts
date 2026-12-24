import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from "@nestjs/common";
import { CurrentUser } from "../common/decorator/current-user.decorator.js";
import { AssignRiderDto, ConfirmDeliveryDto, CreateStaffDto, ListDispatchDto, ReasonDto, UpdateRiderDto } from "./dispatch.dto.js";
import { DeskOnly, RiderOnly, SuperAdminOnly } from "./dispatch.guard.js";
import { DispatchService } from "./dispatch.service.js";

type User = { id: string; role: string };

/** A rider's own deliveries. */
@RiderOnly()
@Controller("dispatch/rider/orders")
export class RiderController {
  constructor(private dispatch: DispatchService) {}

  @Get()
  async list(@CurrentUser() user: User) {
    return { message: "OK", data: await this.dispatch.riderOrders(user.id) };
  }

  @Post(":id/pickup")
  async pickup(@Param("id") id: string, @CurrentUser() user: User) {
    return { message: "Picked up", data: await this.dispatch.pickup(id, user) };
  }

  @Post(":id/deliver")
  async deliver(@Param("id") id: string, @Body() dto: ConfirmDeliveryDto, @CurrentUser() user: User) {
    return { message: "Delivery confirmed", data: await this.dispatch.confirm(id, dto.code, user) };
  }

  @Post(":id/failed")
  async failed(@Param("id") id: string, @Body() dto: ReasonDto, @CurrentUser() user: User) {
    return { message: "Recorded", data: await this.dispatch.failed(id, dto.reason, user) };
  }
}

/** The dispatch desk. */
@DeskOnly()
@Controller("dispatch")
export class DeskController {
  constructor(private dispatch: DispatchService) {}

  @Get("orders")
  async board(@Query() q: ListDispatchDto) {
    return { message: "OK", data: await this.dispatch.board(q) };
  }

  @Post("orders/:id/assign")
  async assign(@Param("id") id: string, @Body() dto: AssignRiderDto, @CurrentUser() user: User) {
    return { message: "Rider assigned", data: await this.dispatch.assign(id, dto.riderId, user) };
  }

  @Delete("orders/:id/assign")
  async unassign(@Param("id") id: string, @CurrentUser() user: User) {
    return { message: "Rider removed", data: await this.dispatch.unassign(id, user) };
  }

  @Post("orders/:id/pickup")
  async pickup(@Param("id") id: string, @CurrentUser() user: User) {
    return { message: "Marked as picked up", data: await this.dispatch.pickup(id, user) };
  }

  @Post("orders/:id/failed")
  async failed(@Param("id") id: string, @Body() dto: ReasonDto, @CurrentUser() user: User) {
    return { message: "Recorded", data: await this.dispatch.failed(id, dto.reason, user) };
  }

  @Post("orders/:id/deliver-without-code")
  async override(@Param("id") id: string, @Body() dto: ReasonDto, @CurrentUser() user: User) {
    return { message: "Marked as delivered", data: await this.dispatch.override(id, dto.reason, user) };
  }

  @Get("riders")
  async riders() {
    return { message: "OK", data: await this.dispatch.riders() };
  }

  @Post("riders")
  async createRider(@Body() dto: CreateStaffDto, @CurrentUser() user: User) {
    return { message: "Rider added", data: await this.dispatch.createRider(dto, user) };
  }

  @Patch("riders/:id")
  async updateRider(@Param("id") id: string, @Body() dto: UpdateRiderDto, @CurrentUser() user: User) {
    return { message: "Rider updated", data: await this.dispatch.setRiderActive(id, dto.isActive, user) };
  }

  @Get("dispatchers")
  @SuperAdminOnly()
  async dispatchers() {
    return { message: "OK", data: await this.dispatch.dispatchers() };
  }

  @Patch("dispatchers/:id")
  @SuperAdminOnly()
  async updateDispatcher(@Param("id") id: string, @Body() dto: UpdateRiderDto, @CurrentUser() user: User) {
    return { message: "Dispatcher updated", data: await this.dispatch.setDispatcherActive(id, dto.isActive, user) };
  }

  @Post("dispatchers")
  @SuperAdminOnly()
  async createDispatcher(@Body() dto: CreateStaffDto, @CurrentUser() user: User) {
    return { message: "Dispatcher added", data: await this.dispatch.createDispatcher(dto, user) };
  }
}
