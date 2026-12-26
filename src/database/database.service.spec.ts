import { Test } from "@nestjs/testing";
import { DatabaseService } from "./database.service.js";

describe("DatabaseService", () => {
  it("should be defined", async () => {
    const module = await Test.createTestingModule({ providers: [DatabaseService] })
      .useMocker(() => ({}))
      .compile();

    expect(module.get(DatabaseService)).toBeDefined();
  });
});
