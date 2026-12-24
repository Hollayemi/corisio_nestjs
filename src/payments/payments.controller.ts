import { BadRequestException, Controller, Get, Logger, Query, Res } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DatabaseService } from '../database/database.service.js';
import { SettlementService } from './settlement.service.js';
import { InitializedDto } from './dto/initialized.dto.js';
import type { Response } from 'express';

/** Where Paystack sends the customer's browser. Public, and safe to open any number of times. */
@Controller('payments')
export class PaymentsController {
  private readonly logger = new Logger(PaymentsController.name);

  constructor(
    private settlement: SettlementService,
    private db: DatabaseService,
    private config: ConfigService,
  ) { }

  @Get('verify')
  // Uses the raw response so the global response envelope can't swallow the redirect.
  async verify(@Query() query: InitializedDto, @Res() res: Response) {
    const payment = await this.db.payment.findUnique({
      where: { providerRef: query.reference },
      select: { id: true, orderId: true, subscriptionId: true },
    });
    if (!payment) throw new BadRequestException('Unknown payment reference');

    try {
      await this.settlement.verifyAndSettle(query.reference);
    } catch (err) {
      // The webhook or the expiry sweep will settle it; still send the customer back.
      this.logger.warn(`Couldn't verify ${query.reference}: ${(err as Error).message}`);
    }

    const frontend = this.config.get<string>('FRONTEND_URL') ?? 'http://localhost:3000';
    return res.redirect(
      302,
      payment.subscriptionId
        ? `${frontend}/subscription/checkout?subscription=${payment.id}`
        : `${frontend}/orders?order=${payment.orderId}`,
    );
  }
}
