import { Test } from "@nestjs/testing";
import { StoreProfileController } from "./stores.controller.js";

describe("StoreProfileController", () => {
  it("should be defined", async () => {
    const module = await Test.createTestingModule({ controllers: [StoreProfileController] })
      .useMocker(() => ({}))
      .compile();

    expect(module.get(StoreProfileController)).toBeDefined();
  });
});
