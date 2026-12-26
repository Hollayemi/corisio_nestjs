import { Test } from "@nestjs/testing";
import { StoreProfileService } from "./stores.service.js";

describe("StoreProfileService", () => {
  it("should be defined", async () => {
    const module = await Test.createTestingModule({ providers: [StoreProfileService] })
      .useMocker(() => ({}))
      .compile();

    expect(module.get(StoreProfileService)).toBeDefined();
  });
});
