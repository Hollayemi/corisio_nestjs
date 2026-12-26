import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import { JwtAuthGuard } from "../auth/guards/jwt-auth.guard.js";
import { CurrentUser } from "../common/decorator/current-user.decorator.js";
import { NotificationsService } from "./notifications.service.js";
import { WebPushAdapter } from "./channels/webpush.adapter.js";
import { PushSubscriptionDto, PushUnsubscribeDto } from "./dto/push-subscription.dto.js";

@UseGuards(JwtAuthGuard)
@Controller("notifications")
export class NotificationsController {
  constructor(
    private svc: NotificationsService,
    private webpush: WebPushAdapter,
  ) { }

  /** The bell dropdown. */
  @Get()
  async list(
    @CurrentUser() u: { id: string },
    @Query("limit") limit?: string,
  ) {
    return {
      message: "OK",
      data: {
        items: await this.svc.listForUser(u.id, {
          limit: Math.min(Math.max(Number(limit) || 20, 1), 50),
        }),
      },
    };
  }

  @Get("unread-count")
  async unread(@CurrentUser() u: { id: string }) {
    return {
      message: "OK",
      data: { count: await this.svc.unreadCount(u.id) },
    };
  }

  @Post(":id/opened")
  async markOpened(
    @CurrentUser() u: { id: string },
    @Param("id") id: string,
  ) {
    return {
      message: "Marked opened",
      data: await this.svc.markOpened(u.id, id),
    };
  }

  @Post("mark-all-opened")
  async markAll(@CurrentUser() u: { id: string }) {
    await this.svc.markAllOpened(u.id);
    return { message: "OK", data: null };
  }

  /** Browser push registration. Called by the frontend after `PushManager.subscribe()`. */
  @Get("push/public-key")
  publicKey() {
    return { message: "OK", data: { publicKey: this.webpush.publicKey } };
  }

  @Post("push/subscribe")
  async subscribePush(
    @CurrentUser() u: { id: string },
    @Body() body: PushSubscriptionDto,
    @Headers("user-agent") ua?: string,
  ) {
    await this.svc.registerPushSubscription(u.id, body, ua);
    return { message: "Subscribed", data: null };
  }

  @Post("push/unsubscribe")
  async unsubscribePush(
    @CurrentUser() u: { id: string },
    @Body() body: PushUnsubscribeDto,
  ) {
    await this.svc.unregisterPushSubscription(u.id, body.endpoint);
    return { message: "Unsubscribed", data: null };
  }
}