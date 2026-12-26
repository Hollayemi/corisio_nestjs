import { Test } from "@nestjs/testing";
import { UsersController } from "./users.controller.js";

describe("UsersController", () => {
  it("should be defined", async () => {
    const module = await Test.createTestingModule({ controllers: [UsersController] })
      .useMocker(() => ({}))
      .compile();

    expect(module.get(UsersController)).toBeDefined();
  });
});
