import { Test } from "@nestjs/testing";
import { ProductsService } from "./products.service.js";

describe("ProductsService", () => {
  it("should be defined", async () => {
    const module = await Test.createTestingModule({ providers: [ProductsService] })
      .useMocker(() => ({}))
      .compile();

    expect(module.get(ProductsService)).toBeDefined();
  });
});
