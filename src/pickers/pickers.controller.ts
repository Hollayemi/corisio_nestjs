import { Body, Controller, Delete, Get, Param, Patch, Post, Put, UseGuards } from "@nestjs/common";
import { JwtAuthGuard } from "../auth/guards/jwt-auth.guard.js";
import { CurrentUser } from "../common/decorator/current-user.decorator.js";
import { CreatePickerDto, SetOrderPickerDto, UpdatePickerDto } from "./picker.dto.js";
import { PickersService } from "./pickers.service.js";

@UseGuards(JwtAuthGuard)
@Controller()
export class PickersController {
  constructor(private pickers: PickersService) {}

  @Get("users/me/pickers")
  async list(@CurrentUser() u: { id: string }) {
    return { message: "OK", data: await this.pickers.list(u.id) };
  }

  @Post("users/me/pickers")
  async create(@CurrentUser() u: { id: string }, @Body() dto: CreatePickerDto) {
    return { message: "Picker added", data: await this.pickers.create(u.id, dto) };
  }

  @Patch("users/me/pickers/:id")
  async update(@CurrentUser() u: { id: string }, @Param("id") id: string, @Body() dto: UpdatePickerDto) {
    return { message: "Picker updated", data: await this.pickers.update(u.id, id, dto) };
  }

  @Delete("users/me/pickers/:id")
  async remove(@CurrentUser() u: { id: string }, @Param("id") id: string) {
    return { message: "Picker removed", data: await this.pickers.remove(u.id, id) };
  }

  /** Change the picker, or send the same one a new code. */
  @Put("orders/:id/picker")
  async setOnOrder(@CurrentUser() u: { id: string }, @Param("id") id: string, @Body() dto: SetOrderPickerDto) {
    return { message: "Picker saved", data: await this.pickers.setOnOrder(u.id, id, dto.pickerId) };
  }
}
