import { ForbiddenException } from "@nestjs/common";

/** A suspended or closed store can still be looked at, but nothing in it can be changed. */
export function assertStoreWritable(status: string, method: string) {
  if (["GET", "HEAD", "OPTIONS"].includes(method)) return;
  if (status === "SUSPENDED" || status === "CLOSED") {
    throw new ForbiddenException(`This store is ${status.toLowerCase()}, so it can't make changes`);
  }
}
