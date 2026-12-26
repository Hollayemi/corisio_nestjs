import { Test } from "@nestjs/testing";
import { AuthController } from "./auth.controller.js";

describe("AuthController", () => {
  it("should be defined", async () => {
    const module = await Test.createTestingModule({ controllers: [AuthController] })
      .useMocker(() => ({}))
      .compile();

    expect(module.get(AuthController)).toBeDefined();
  });
});
