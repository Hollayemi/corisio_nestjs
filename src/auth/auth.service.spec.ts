import { Test } from "@nestjs/testing";
import { AuthService } from "./auth.service.js";

describe("AuthService", () => {
  it("should be defined", async () => {
    const module = await Test.createTestingModule({ providers: [AuthService] })
      .useMocker(() => ({}))
      .compile();

    expect(module.get(AuthService)).toBeDefined();
  });
});
