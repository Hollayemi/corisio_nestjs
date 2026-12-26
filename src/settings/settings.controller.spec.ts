import { Test } from "@nestjs/testing";
import { AdminSettingsController } from "./settings.controller.js";

describe("AdminSettingsController", () => {
  it("should be defined", async () => {
    const module = await Test.createTestingModule({ controllers: [AdminSettingsController] })
      .useMocker(() => ({}))
      .compile();

    expect(module.get(AdminSettingsController)).toBeDefined();
  });
});
