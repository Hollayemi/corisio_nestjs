import { Test } from "@nestjs/testing";
import { PublicProductsController } from "./products.controller.js";

describe("PublicProductsController", () => {
  it("should be defined", async () => {
    const module = await Test.createTestingModule({ controllers: [PublicProductsController] })
      .useMocker(() => ({}))
      .compile();

    expect(module.get(PublicProductsController)).toBeDefined();
  });
});
