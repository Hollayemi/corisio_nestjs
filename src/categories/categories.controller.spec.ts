import { Test } from "@nestjs/testing";
import { PublicCategoriesController } from "./categories.controller.js";

describe("PublicCategoriesController", () => {
  it("should be defined", async () => {
    const module = await Test.createTestingModule({ controllers: [PublicCategoriesController] })
      .useMocker(() => ({}))
      .compile();

    expect(module.get(PublicCategoriesController)).toBeDefined();
  });
});
