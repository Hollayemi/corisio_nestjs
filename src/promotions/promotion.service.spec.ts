import { Test } from "@nestjs/testing";
import { PromotionsService } from "./promotion.service.js";

describe("PromotionsService", () => {
  it("should be defined", async () => {
    const module = await Test.createTestingModule({ providers: [PromotionsService] })
      .useMocker(() => ({}))
      .compile();

    expect(module.get(PromotionsService)).toBeDefined();
  });
});
