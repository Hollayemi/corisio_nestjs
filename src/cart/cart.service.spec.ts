import { Test } from "@nestjs/testing";
import { CartService } from "./cart.service.js";

describe("CartService", () => {
  it("should be defined", async () => {
    const module = await Test.createTestingModule({ providers: [CartService] })
      .useMocker(() => ({}))
      .compile();

    expect(module.get(CartService)).toBeDefined();
  });
});
