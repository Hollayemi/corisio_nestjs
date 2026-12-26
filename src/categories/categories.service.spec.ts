import { Test } from "@nestjs/testing";
import { CategoriesService } from "./categories.service.js";

describe("CategoriesService", () => {
  it("should be defined", async () => {
    const module = await Test.createTestingModule({ providers: [CategoriesService] })
      .useMocker(() => ({}))
      .compile();

    expect(module.get(CategoriesService)).toBeDefined();
  });
});
