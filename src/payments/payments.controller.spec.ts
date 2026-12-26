import { Test } from "@nestjs/testing";
import { PaymentsController } from "./payments.controller.js";

describe("PaymentsController", () => {
  it("should be defined", async () => {
    const module = await Test.createTestingModule({ controllers: [PaymentsController] })
      .useMocker(() => ({}))
      .compile();

    expect(module.get(PaymentsController)).toBeDefined();
  });
});
