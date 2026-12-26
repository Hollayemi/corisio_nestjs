import { Test } from "@nestjs/testing";
import { OrdersService } from "./orders.service.js";

describe("OrdersService", () => {
  it("should be defined", async () => {
    const module = await Test.createTestingModule({ providers: [OrdersService] })
      .useMocker(() => ({}))
      .compile();

    expect(module.get(OrdersService)).toBeDefined();
  });
});
