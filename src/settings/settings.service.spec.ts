import { Test } from "@nestjs/testing";
import { TeamService } from "./team.service.js";

describe("TeamService", () => {
  it("should be defined", async () => {
    const module = await Test.createTestingModule({ providers: [TeamService] })
      .useMocker(() => ({}))
      .compile();

    expect(module.get(TeamService)).toBeDefined();
  });
});
