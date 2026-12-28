import { StoreRoles } from "../auth/guards/store-roles.decorator.js";
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UploadedFile,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
} from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import { FileInterceptor, FilesInterceptor } from "@nestjs/platform-express";
import { memoryStorage } from "multer";

import { CreateProductDto } from "./dto/create-product.dto.js";
import { UpdateProductDto } from "./dto/update-product.dto.js";
import { ListProductsDto } from "./dto/list-products.dto.js";
import { AdjustStockDto } from "./dto/adjust-stock.dto.js";
import { ImportProductsDto } from "./dto/import-products.dto.js";
import { ProductImportService } from "./import/product-import.service.js";
import { ProductsService } from "./products.service.js";
import { CloudinaryService } from "../cloudinary/cloudinary.js";

import { JwtAuthGuard } from "../auth/guards/jwt-auth.guard.js";
import { StoreContextGuard } from "../auth/guards/store-context.guard.js";
import { StoreMemberGuard } from "../auth/guards/store-member.guard.js";

@UseGuards(JwtAuthGuard, StoreContextGuard, StoreMemberGuard)
@Controller("admin/inventory")
export class AdminProductsController {
  constructor(
    private products: ProductsService,
    private cloudinary: CloudinaryService,
    private imports: ProductImportService,
  ) { }

  @Get()
  async list(@Req() req: any, @Query() dto: ListProductsDto) {
    return {
      message: "OK",
      data: await this.products.listAdmin(req.storeId, dto),
    };
  }

  @Get("stats")
  async stats(@Req() req: any) {
    return {
      message: "OK",
      data: await this.products.inventoryStats(req.storeId),
    };
  }

  @Get(":id")
  async detail(@Req() req: any, @Param("id") id: string) {
    return {
      message: "OK",
      data: await this.products.findOne(req.storeId, id),
    };
  }

  @StoreRoles("OWNER", "OPERATIONS_MANAGER", "INVENTORY_MANAGER")
  @Post()
  @UseInterceptors(FilesInterceptor("images", 8, { storage: memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } }))
  async create(
    @Req() req: any,
    @Body() dto: CreateProductDto,
    @UploadedFiles() images?: Express.Multer.File[],
  ) {
    if (!images?.length) {
      throw new BadRequestException("Product image required");
    }
    const urls = await this.cloudinary.uploadMany(images);
    return {
      message: "Product created",
      data: await this.products.create(req.storeId, {
        ...dto,
        unitPrice: Number(dto.unitPrice),
        weight: dto.weight != null ? Number(dto.weight) : undefined,
        stock: dto.stock != null ? Number(dto.stock) : undefined,
        reorderLevel:
          dto.reorderLevel != null ? Number(dto.reorderLevel) : undefined,
        images: urls,
      }),
    };
  }

  /** Many products at once from a .csv or .xlsx file. Send dryRun=true to check it first. */
  @StoreRoles("OWNER", "OPERATIONS_MANAGER", "INVENTORY_MANAGER")
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post("import")
  @UseInterceptors(FileInterceptor("file", { storage: memoryStorage(), limits: { fileSize: 4 * 1024 * 1024 } }))
  async import(
    @Req() req: any,
    @Body() dto: ImportProductsDto,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    if (!file) throw new BadRequestException("Choose a .csv or .xlsx file");
    const data = await this.imports.run(req.storeId, file, {
      dryRun: dto.dryRun === "true",
      publishWithoutImages: dto.publishWithoutImages === "true",
    });
    return { message: data.dryRun ? "File checked" : "Import finished", data };
  }

  @StoreRoles("OWNER", "OPERATIONS_MANAGER", "INVENTORY_MANAGER")
  @Patch(":id")
  @UseInterceptors(FilesInterceptor("images", 8, { storage: memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } }))
  async update(
    @Req() req: any,
    @Param("id") id: string,
    @Body() dto: UpdateProductDto,
    @UploadedFiles() images?: Express.Multer.File[],
  ) {
    // New pictures replace the old ones; none sent leaves them alone
    const urls = images?.length ? await this.cloudinary.uploadMany(images) : undefined;
    return {
      message: "Product updated",
      data: await this.products.update(req.storeId, id, {
        ...dto,
        unitPrice: dto.unitPrice != null ? Number(dto.unitPrice) : undefined,
        weight: dto.weight != null ? Number(dto.weight) : undefined,
        stock: dto.stock != null ? Number(dto.stock) : undefined,
        reorderLevel: dto.reorderLevel != null ? Number(dto.reorderLevel) : undefined,
        images: urls,
      }),
    };
  }

  @StoreRoles("OWNER", "OPERATIONS_MANAGER", "INVENTORY_MANAGER")
  @Delete(":id")
  async remove(@Req() req: any, @Param("id") id: string) {
    return {
      message: "Product removed",
      data: await this.products.remove(req.storeId, id),
    };
  }

  @StoreRoles("OWNER", "OPERATIONS_MANAGER", "INVENTORY_MANAGER")
  @Post(":id/stock")
  async adjustStock(
    @Req() req: any,
    @Param("id") id: string,
    @Body() body: AdjustStockDto,
  ) {
    return {
      message: "Stock adjusted",
      data: await this.products.adjustStock(
        req.storeId,
        id,
        body.delta,
        body.reason,
        body.reference,
      ),
    };
  }
}