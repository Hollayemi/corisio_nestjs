import type { Prisma } from "../generated/prisma/client.js";

/**
 * Call after stock has moved. A live product that runs out becomes UNCONFIRMED (hidden until
 * the store decides); an UNCONFIRMED one that has stock again goes back on sale. Any other
 * status is the store's or the platform's choice and is left alone.
 */
export async function reconcileStockStatus(
  tx: Pick<Prisma.TransactionClient, "product">,
  productIds: string[],
) {
  // Sorted so two orders touching the same products can't deadlock
  for (const id of [...new Set(productIds)].sort()) {
    const p = await tx.product.findUnique({
      where: { id },
      select: { status: true, stock: true, variantOption: true, variants: { select: { stock: true } } },
    });
    if (!p) continue;
    const available = availableStock(p);
    if (p.status === "ACTIVE" && available <= 0) {
      await tx.product.update({ where: { id }, data: { status: "UNCONFIRMED" } });
    } else if (p.status === "UNCONFIRMED" && available > 0) {
      await tx.product.update({ where: { id }, data: { status: "ACTIVE" } });
    }
  }
}

/** A product with variants is sold through them, so its own stock number doesn't count. */
export function availableStock(p: { stock: number; variantOption: string; variants: { stock: number }[] }) {
  return p.variantOption === "PARENT" && p.variants.length
    ? p.variants.reduce((n, v) => n + v.stock, 0)
    : p.stock;
}
