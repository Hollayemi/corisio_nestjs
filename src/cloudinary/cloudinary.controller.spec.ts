import { Test } from "@nestjs/testing";
import { CloudinaryController } from "./cloudinary.controller.js";

describe("CloudinaryController", () => {
  it("should be defined", async () => {
    const module = await Test.createTestingModule({ controllers: [CloudinaryController] })
      .useMocker(() => ({}))
      .compile();

    expect(module.get(CloudinaryController)).toBeDefined();
  });
});
