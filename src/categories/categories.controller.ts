import { Controller, Get, Param } from "@nestjs/common";
import { CategoriesService } from "./categories.service.js";

@Controller("catalog/categories")
export class PublicCategoriesController {
  constructor(private categories: CategoriesService) { }

  @Get()
  async list() {
    return { message: "OK", data: await this.categories.listPublic() };
  }

  @Get(":slug")
  async detail(@Param("slug") slug: string) {
    return { message: "OK", data: await this.categories.findBySlug(slug) };
  }
}
