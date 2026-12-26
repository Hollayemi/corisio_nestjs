import { Test } from "@nestjs/testing";
import { PaymentsService } from "./payments.service.js";

describe("PaymentsService", () => {
  it("should be defined", async () => {
    const module = await Test.createTestingModule({ providers: [PaymentsService] })
      .useMocker(() => ({}))
      .compile();

    expect(module.get(PaymentsService)).toBeDefined();
  });
});
