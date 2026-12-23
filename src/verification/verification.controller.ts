import { BadRequestException, Body, Controller, Delete, Get, Param, Post, UploadedFile, UseGuards, UseInterceptors } from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { memoryStorage } from "multer";
import type { AuthUser } from "../auth/auth.types.js";
import { JwtAuthGuard } from "../auth/guards/jwt-auth.guard.js";
import { CurrentUser } from "../common/decorator/current-user.decorator.js";
import { MAX_DOCUMENT_BYTES } from "./verification.config.js";
import { VerificationService } from "./verification.service.js";

@UseGuards(JwtAuthGuard)
@Controller("stores/:storeId/verification")
export class VerificationController {
  constructor(private verification: VerificationService) {}

  @Get()
  async get(@CurrentUser() u: AuthUser, @Param("storeId") storeId: string) {
    return { message: "OK", data: await this.verification.get(u.id, storeId) };
  }

  @Post("documents")
  @UseInterceptors(FileInterceptor("file", { storage: memoryStorage(), limits: { fileSize: MAX_DOCUMENT_BYTES, files: 1 } }))
  async upload(
    @CurrentUser() u: AuthUser,
    @Param("storeId") storeId: string,
    @Body("type") type: string,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    if (typeof type !== "string") throw new BadRequestException("Document type is required");
    return { message: "Document uploaded", data: await this.verification.upload(u.id, storeId, type, file) };
  }

  @Delete("documents/:type")
  async remove(@CurrentUser() u: AuthUser, @Param("storeId") storeId: string, @Param("type") type: string) {
    return { message: "Document removed", data: await this.verification.remove(u.id, storeId, type) };
  }

  @Post("submit")
  async submit(@CurrentUser() u: AuthUser, @Param("storeId") storeId: string) {
    return { message: "Sent for review", data: await this.verification.submit(u.id, storeId) };
  }
}
