import { Test } from "@nestjs/testing";
import { UsersService } from "./users.service.js";

describe("UsersService", () => {
  it("should be defined", async () => {
    const module = await Test.createTestingModule({ providers: [UsersService] })
      .useMocker(() => ({}))
      .compile();

    expect(module.get(UsersService)).toBeDefined();
  });
});
