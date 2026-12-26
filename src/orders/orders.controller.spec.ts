import { Test } from "@nestjs/testing";
import { OrdersController } from "./orders.controller.js";

describe("OrdersController", () => {
  it("should be defined", async () => {
    const module = await Test.createTestingModule({ controllers: [OrdersController] })
      .useMocker(() => ({}))
      .compile();

    expect(module.get(OrdersController)).toBeDefined();
  });
});
