# Platform admin API (`/api/super-admin/*`)

Backend for the Corisio platform admin dashboard (frontend: `corisio_abuja`, route `/super-admin`).
Everything here is **server-enforced**: the frontend hides what a role can't do, but this API is what actually refuses it.

## How access works

1. `JwtAuthGuard` loads the user **fresh from the database on every request** and checks the session, so a deactivated, suspended or signed-out admin loses access immediately and role changes apply at once.
2. `PermissionsGuard` then requires a platform role and the permission the handler declares with `@RequirePermission(...)`. **Deny by default:** a handler with no declared permission is refused, even for a super admin.
3. Roles and their permissions are in `permissions.ts` (`ROLE_PERMISSIONS`). The permission keys are the same strings the frontend uses. `GET /users/me` and the login response return `permissions` for platform staff.

| Role | Can |
|---|---|
| `SUPER_ADMIN` | everything |
| `ADMIN` | everything except changing platform settings |
| `FINANCE` | overview, orders, payments (view + verify) |
| `SUPPORT` | overview, users, store owners, stores, orders (view only) |
| `MODERATOR` | overview, store owners/stores (view), products (view + moderate), categories |

### Creating the first platform admin

There is no sign-up for staff. Register a normal account, then promote it once, directly in the database:

```sql
UPDATE "User" SET role = 'SUPER_ADMIN' WHERE email = 'you@example.com';
```

After that, super admins promote others the same way for now (a staff-management screen is Phase 2). Use the real `Role` values: `SUPER_ADMIN`, `ADMIN`, `FINANCE`, `SUPPORT`, `MODERATOR`.

## Endpoints

All responses use the standard envelope. Lists are always server-paginated: `?page=1&perPage=20` (max 100), plus `search`, `status`, `from`, `to` (`YYYY-MM-DD`, Lagos days) and an allow-listed `sort` (`createdAt` or `-createdAt`).

| Method | Path | Permission |
|---|---|---|
| GET | `/overview?period=today\|7d\|30d\|90d\|year\|custom&from&to` | overview.view |
| GET | `/users`, `/users/:id` | users.view |
| PATCH | `/users/:id/status` `{status: active\|suspended\|blocked, reason?}` | users.manage |
| GET | `/store-owners` | store_owners.view |
| PATCH | `/store-owners/:id/status` | store_owners.manage |
| GET | `/stores`, `/stores/:id` | stores.view |
| POST | `/stores/:id/approve`, `/stores/:id/reject {reason}` | stores.manage |
| PATCH | `/stores/:id/status` `{status: approved\|suspended, reason?}` | stores.manage |
| GET | `/products` | products.view |
| POST | `/products/:id/approve`, `/products/:id/reject {reason}` | products.moderate |
| PATCH | `/products/:id/status` `{status: published\|suspended, reason?}` | products.moderate |
| GET / POST / PATCH | `/categories`, `/categories/:id` | products.view / categories.manage |
| GET | `/orders`, `/orders/:id` | orders.view |
| GET | `/transactions`, `/transactions/:id` | payments.view |
| POST | `/transactions/:id/verify` | payments.verify |
| GET / PATCH | `/settings` (PATCH needs `reason`) | settings.view / settings.manage |
| GET | `/activity-logs` | audit.view |

## Rules the code guarantees

- **Reasons:** suspend, block, reject and every settings change need a reason (min 5 chars). It is stored in `AuditLog.reason` and emailed to the affected person where relevant.
- **Atomic transitions:** a status change only applies if the record is still in an allowed starting state, so double clicks and two admins at once can't both win (409 otherwise). Illegal jumps (e.g. approving a rejected store) are refused.
- **Audit trail:** every mutation writes an `AuditLog` row in the same transaction as the change (actor, action, before/after, reason, IP, user agent). There is no API to edit or delete entries.
- **Never manageable here:** platform staff accounts, and your own account.
- **Blocked/suspended accounts** can't sign in and their sessions are revoked. Suspending a store owner suspends their live stores; reactivating restores only those it suspended (`Store.suspendedViaOwner`).
- **Payments:** the browser never sets a payment status. `verify` asks Paystack (read-only), compares the amount, and only finalizes through the existing `confirmPayment` when the payment isn't already `SUCCESS`, so an order can't be reset by re-verifying. Amount mismatches change nothing and are logged.
- **Money:** GMV (orders placed, excluding cancelled), successful payment volume (confirmed payments) and platform commission are three different numbers. Commission is summed from the snapshot stored on each order; if no order has one, the KPI is `null` rather than a fake 0. Unavailable metrics (payouts, tickets) are `null`.
- **Product moderation:** with `PlatformSettings.productModeration = MODERATED`, a store's product goes `PENDING_REVIEW` before it is live. Stores cannot set `PENDING_REVIEW`/`REJECTED`/`SUSPENDED` themselves or un-suspend a product. The public catalog always returns only `ACTIVE` products from `ACTIVE` stores, whatever `status` a caller passes.

## Store verification, earnings and payouts (added later)

Code: `src/verification` (documents), `src/finance` (ledger, bank accounts, withdrawals), `src/super-admin/payouts`, plus review endpoints in `src/super-admin/stores`. Contract with the frontend: `STORE_OWNER_API.md` in the frontend repo.

**Configuration (required):**
- `PAYOUT_ENCRYPTION_KEY`: 32 bytes as 64 hex characters (generate with `openssl rand -hex 32`). Bank account numbers are encrypted with it; without it, saving or paying out refuses to run. Losing the key makes saved account numbers unreadable, so back it up like any secret.
- `BANK_ACCOUNT_COOLDOWN_HOURS` (default 24): after a bank account is added or changed, withdrawals are paused this long.
- Cloudinary credentials as already used. Documents are uploaded as private `authenticated` assets and opened only through links that expire after 10 minutes.

**How the money works**
- Commission is worked out when the order is placed (store override, else the platform rate) and stored on the order. Formula in `src/finance/commission.ts`: percentage of subtotal minus discounts, delivery fee excluded. This is an assumption; change it in that one file.
- When an order is **delivered** (and has a confirmed payment) the sale and the commission are booked to the store's append-only ledger. A store's balance is always the sum of its ledger entries. Booking the same event twice is harmless (unique key). `PlatformSettings.payoutHoldDays` delays when money becomes withdrawable.
- A withdrawal locks the store row, checks the balance inside the transaction and sets the money aside. The browser's request id makes retries and double clicks return the same payout. Each payout keeps a snapshot of the destination account at the time it was requested.
- Platform side: requested -> approved -> paid | failed, requested -> rejected. Rejected/failed give the money back. If `PlatformSettings.payoutDualControlAbove` is set, the person who approved a payout of that size or more can't also mark it paid. Full account numbers appear only in the payout detail call, which is logged.
- Store approval is refused until all required documents are approved by a person.

## Known gaps (Phase 2 / needs a decision)

- **Refunds and returns are not processable yet.** Customers can file a return request, but nothing approves it, refunds the customer or changes the order status. `LedgerService.reverseOrder` is ready (and tested) and must be called by that flow when it is built.
- **Payouts are paid by hand** (bank transfer, then "mark paid"). Paystack Transfers can automate it later without changing the states.
- **Settings screen:** `payoutHoldDays` and `payoutDualControlAbove` exist in the database but have no field in the admin settings page yet.
- Email notifications are best effort; there are no in-app notifications.
- Rate limiting of bank lookups is in memory (per server instance).

- **Commission is not yet stamped on new orders.** `Order.commissionRate/commissionAmount` exist, but order placement doesn't fill them because the formula (on subtotal? delivery fee? discounts?) is a business decision. Until then the commission KPI shows "not available yet".
- **No rate limiting** on these endpoints (the repo has no throttler installed). Add `@nestjs/throttler` before launch, especially for `verify`, status changes and settings.
- **Email/phone are not masked** for any role yet; add a `users.view_pii` permission if some roles shouldn't see them.
- Payouts, refunds, disputes, support tickets, internal user notes and staff management are not built (the API returns `null`/`[]` for them).
- `Payment` has no `verifiedAt` column; it is derived from `paidAt` / `metadata.paidAt`.
- `PaystackService.confirmPayment` is not idempotent (its guard is commented out). The admin verify path avoids it when already paid, but a webhook and an admin verify racing on a pending payment could both run it.

## Tests

- Unit: `npx vitest run src/super-admin` (permissions matrix, guard, moderation rules, date ranges).
- End-to-end (real Postgres, real guards/pipes): needs a **local** database with all migrations applied.
  `SA_E2E_DATABASE_URL=postgresql://user:pw@localhost:5432/corisio_test npx vitest run --config ./vitest.config.e2e.ts test/super-admin.e2e-spec.ts`
  It writes test rows and refuses to run against a non-local URL.
