import { Test } from "@nestjs/testing";
import { CartController } from "./cart.controller.js";

describe("CartController", () => {
  it("should be defined", async () => {
    const module = await Test.createTestingModule({ controllers: [CartController] })
      .useMocker(() => ({}))
      .compile();

    expect(module.get(CartController)).toBeDefined();
  });
});
