import { Injectable, Logger } from "@nestjs/common";
import { NotificationsService } from "../../notification/notifications.service.js";
import { DatabaseService } from "../../database/database.service.js";

/** Best-effort email to the affected person. A failed email never undoes an admin action. */
@Injectable()
export class SANotifier {
  private readonly logger = new Logger(SANotifier.name);
  constructor(
    private notifications: NotificationsService,
    private db: DatabaseService,
  ) {}

  async tell(userId: string, subject: string, body: string) {
    try {
      await this.notifications.notify({ userId, channels: ["EMAIL"], subject, body });
    } catch (err) {
      this.logger.warn(`Could not notify ${userId}: ${(err as Error).message}`);
    }
  }

  /** Everyone who owns this store (usually one person). */
  async tellStoreOwners(storeId: string, subject: string, body: string) {
    const owners = await this.db.storeMember.findMany({
      where: { storeId, role: "OWNER" },
      select: { userId: true },
    });
    await Promise.all(owners.map((o) => this.tell(o.userId, subject, body)));
  }
}
