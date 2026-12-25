import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { DatabaseService } from "../database/database.service.js";
import { OrderAlertsService } from "../order-alerts/order-alerts.service.js";
import { lockOrder, newDeliveryCode } from "../orders/order-lifecycle.js";
import { toE164Digits } from "../common/utils/phone.util.js";
import { CreatePickerDto, UpdatePickerDto } from "./picker.dto.js";

const MAX_PICKERS = 10;
const OPEN = ["PENDING", "PROCESSING", "OUT_FOR_DELIVERY"] as const;
const FIELDS = { id: true, name: true, phone: true, email: true } as const;

@Injectable()
export class PickersService {
  constructor(
    private db: DatabaseService,
    private alerts: OrderAlertsService,
  ) {}

  list(userId: string) {
    return this.db.picker.findMany({ where: { userId }, select: FIELDS, orderBy: { createdAt: "desc" } });
  }

  async create(userId: string, dto: CreatePickerDto) {
    if ((await this.db.picker.count({ where: { userId } })) >= MAX_PICKERS) {
      throw new BadRequestException(`You can save up to ${MAX_PICKERS} pickers`);
    }
    const phone = this.phone(dto.phone);
    await this.assertPhoneFree(userId, phone);
    const picker = await this.db.picker.create({
      data: { userId, name: dto.name.trim(), phone, email: dto.email.toLowerCase() },
      select: FIELDS,
    });
    void this.alerts.pickerAdded(userId, picker);
    return picker;
  }

  async update(userId: string, id: string, dto: UpdatePickerDto) {
    await this.own(userId, id);
    const phone = dto.phone ? this.phone(dto.phone) : undefined;
    if (phone) await this.assertPhoneFree(userId, phone, id);
    return this.db.picker.update({
      where: { id },
      data: { name: dto.name?.trim(), phone, email: dto.email?.toLowerCase() },
      select: FIELDS,
    });
  }

  async remove(userId: string, id: string) {
    await this.own(userId, id);
    const open = await this.db.order.count({ where: { pickerId: id, status: { in: [...OPEN] } } });
    if (open) throw new ConflictException("This picker has an order waiting. Change the picker on that order first.");
    await this.db.picker.delete({ where: { id } });
    return { id };
  }

  /** Sets, changes or removes the picker on an order. A paid order always gets a fresh code. */
  async setOnOrder(userId: string, orderId: string, pickerId?: string) {
    const picker = pickerId ? await this.own(userId, pickerId) : null;
    const found = await this.db.order.findFirst({ where: { id: orderId, userId }, select: { id: true } });
    if (!found) throw new NotFoundException("Order not found");

    const previous = await this.db.$transaction(async (tx) => {
      const order = await lockOrder(tx, orderId);
      if (order.deliveryType !== "PICKUP") throw new BadRequestException("Only pickup orders can have a picker");
      if (!(OPEN as readonly string[]).includes(order.status)) {
        throw new BadRequestException("This order can no longer be changed");
      }
      await tx.order.update({
        where: { id: orderId },
        data: {
          pickerId: picker?.id ?? null,
          pickerName: picker?.name ?? null,
          pickerPhone: picker?.phone ?? null,
          pickerEmail: picker?.email ?? null,
          pickupCode: picker && order.paidAt ? newDeliveryCode() : null,
          pickupCodeAttempts: 0,
        },
      });
      return { email: order.pickerEmail, name: order.pickerName, paid: !!order.paidAt };
    });

    if (previous.paid) {
      if (previous.email && previous.email !== picker?.email) {
        void this.alerts.pickerRemoved(orderId, { email: previous.email, name: previous.name ?? "there" });
      }
      if (picker) void this.alerts.pickerAssigned(orderId);
    }
    return { orderId, picker: picker ? { id: picker.id, name: picker.name, phone: picker.phone } : null };
  }

  private async own(userId: string, id: string) {
    const picker = await this.db.picker.findFirst({ where: { id, userId }, select: FIELDS });
    if (!picker) throw new NotFoundException("Picker not found");
    return picker;
  }

  private phone(input: string) {
    const phone = toE164Digits(input);
    if (!phone) throw new BadRequestException("Enter a valid phone number");
    return phone;
  }

  private async assertPhoneFree(userId: string, phone: string, exceptId?: string) {
    const clash = await this.db.picker.findFirst({ where: { userId, phone, id: { not: exceptId } } });
    if (clash) throw new ConflictException("You already saved a picker with this phone number");
  }
}
