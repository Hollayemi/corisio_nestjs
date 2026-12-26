import { Test } from "@nestjs/testing";
import { AdminOverviewService } from "./admin-overview.service.js";

describe("AdminOverviewService", () => {
  it("should be defined", async () => {
    const module = await Test.createTestingModule({ providers: [AdminOverviewService] })
      .useMocker(() => ({}))
      .compile();

    expect(module.get(AdminOverviewService)).toBeDefined();
  });
});
