# Pickers and WhatsApp alerts

## Deploy
1. `npx prisma migrate deploy` (adds `Picker` and the pickup columns on `Order`).
2. Deploy the API before the web app.

## WhatsApp Cloud API setup
1. At developers.facebook.com create a Business app and add the WhatsApp product.
2. In WhatsApp > API Setup, add and verify your business phone number. Copy its Phone number ID.
3. In Business Settings > System users, create a system user, assign the app and the WhatsApp account,
   and generate a token with `whatsapp_business_messaging` and `whatsapp_business_management`.
   The token shown on the API Setup page expires within a day, so don't deploy it.
4. In WhatsApp Manager > Message templates, create these four (category Utility, language English).
   Names and bodies must match `src/notification/channels/whatsapp-templates.ts`.
   - corisio_store_new_order
   - corisio_picker_assigned
   - corisio_order_ready
   - corisio_order_collected
5. Add a payment method to the WhatsApp account.
6. Set the environment variables:

```
WHATSAPP_ACCESS_TOKEN=EAAC3b04KDnQBTQiPKpVv0x3vQf7Xr5lndqU1H2Nec1xjNN93jYwhrSJS9eTYMb5f63IZCFDjs8cHeadUdEjBYbbMtkkPIB4tEDXwelPFxQoNDRI65GL4loHSZCFoXwN2sqUuH2FKr4bZCDBDvLK6rxAgoQjppc7qZAZCGCpKPxdGORKUvwGZBHWTDywe1swqkPJQ5wPNiNa5NCIo38I9ZCBswNWVzlCZCARePAroaVbZBZBzTCFNbuh7BE2l6eIiKWTIGJfT413pyKjr6kOWahJo9GJZA1P3UhDmCgOIgZDZD
WHATSAPP_PHONE_NUMBER_ID=1603889122800317
WHATSAPP_API_VERSION=v23.0   # use the version shown in your Meta dashboard
WHATSAPP_TEMPLATE_LANG=en    # must equal the template's language code
FRONTEND_URL=
```

The store's message goes to `store.whatsapp`, falling back to `store.phone`.
`SENT` in the Notification table means Meta accepted the message, not that it was delivered
(delivery receipts need a webhook, not built yet).
If Meta rejects `corisio_picker_assigned` as an authentication message, remove the code from the
template and its params; the picker still gets it by email.

## API
- `GET|POST /api/users/me/pickers`, `PATCH|DELETE /api/users/me/pickers/:id`
- `POST /api/orders` accepts `pickerId` for `PICKUP`
- `PUT /api/orders/:id/picker` `{ pickerId? }` change, remove, or resend a new code
- `POST /api/admin/orders/:id/verify-pickup` `{ code }` 5 attempts, single use
