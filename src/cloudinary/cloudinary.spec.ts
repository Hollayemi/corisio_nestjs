import { Test } from "@nestjs/testing";
import { CloudinaryService } from "./cloudinary.js";

describe("CloudinaryService", () => {
  it("should be defined", async () => {
    const module = await Test.createTestingModule({ providers: [CloudinaryService] })
      .useMocker(() => ({}))
      .compile();

    expect(module.get(CloudinaryService)).toBeDefined();
  });
});
