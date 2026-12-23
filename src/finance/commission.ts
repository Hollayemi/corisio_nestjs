import { Prisma } from "../generated/prisma/client.js";

export type DecimalLike = Prisma.Decimal | number | string;

/**
 * How Corisio's commission is worked out. This is the ONE place the formula lives.
 *
 * ASSUMPTION (a business decision, easy to change here): commission is charged on the value
 * of the goods after discounts (subtotal - discount). Delivery fees are not commissionable.
 *
 * The result is stored on the order when it is placed, so changing a rate or this formula
 * later never rewrites past orders.
 */
export function commissionBasis(subtotal: DecimalLike, discount: DecimalLike) {
  const basis = new Prisma.Decimal(subtotal).minus(new Prisma.Decimal(discount));
  return basis.isNegative() ? new Prisma.Decimal(0) : basis;
}

export function calculateCommission(
  subtotal: DecimalLike,
  discount: DecimalLike,
  percent: DecimalLike,
) {
  const rate = new Prisma.Decimal(percent);
  const amount = commissionBasis(subtotal, discount)
    .mul(rate)
    .div(100)
    .toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
  return { rate, amount };
}

type Db = Pick<Prisma.TransactionClient, "platformSettings">;

/** A store's own override wins; otherwise the platform rate; otherwise 0. */
export async function effectiveCommissionPercent(
  db: Db,
  store: { commissionRate: Prisma.Decimal | null },
): Promise<Prisma.Decimal> {
  if (store.commissionRate !== null && store.commissionRate !== undefined) {
    return new Prisma.Decimal(store.commissionRate);
  }
  const settings = await db.platformSettings.findUnique({
    where: { id: "platform" },
    select: { commissionPercent: true },
  });
  return new Prisma.Decimal(settings?.commissionPercent ?? 0);
}
