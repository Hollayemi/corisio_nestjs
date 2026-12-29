import { Prisma } from "../generated/prisma/client.js";

export type DecimalLike = Prisma.Decimal | number | string;

/**
 * How Corisio's commission is worked out. This is the ONE place the formula lives.
 *
 * ASSUMPTION (a business decision, easy to change here): commission is charged on the value
 * of the goods after discounts (subtotal - discount). Delivery fees are not commissionable.
 *
 * Each line is charged at its own rate, the first of: the store's override, the product's
 * sub-category rate, the parent category's rate, the platform rate.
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

type MaybeRate = Prisma.Decimal | null | undefined;

/** The rate for one line. `0` is a real rate; only null/undefined falls through. */
export function lineCommissionPercent(
  rates: { store: MaybeRate; category: MaybeRate; parent: MaybeRate },
  platform: DecimalLike,
) {
  return new Prisma.Decimal(rates.store ?? rates.category ?? rates.parent ?? platform);
}

/**
 * Commission for an order whose lines may have different rates. `discount` is what came off
 * that line. The returned `rate` is the blended rate over the whole order.
 */
export function calculateOrderCommission(
  lines: { lineTotal: DecimalLike; discount: DecimalLike; rate: Prisma.Decimal }[],
) {
  let basis = new Prisma.Decimal(0);
  let due = new Prisma.Decimal(0);
  for (const line of lines) {
    const b = commissionBasis(line.lineTotal, line.discount);
    basis = basis.plus(b);
    due = due.plus(b.mul(line.rate).div(100));
  }
  const amount = due.toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
  const sameRate = lines.length > 0 && lines.every((l) => l.rate.equals(lines[0].rate));
  const rate = sameRate
    ? lines[0].rate
    : basis.isZero()
      ? new Prisma.Decimal(0)
      : due.div(basis).mul(100).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
  return { rate, amount };
}

/** Rate used where nothing more specific is set. */
export async function platformCommissionPercent(db: Db): Promise<Prisma.Decimal> {
  return effectiveCommissionPercent(db, { commissionRate: null });
}
