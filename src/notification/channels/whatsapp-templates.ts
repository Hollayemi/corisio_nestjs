/**
 * Business-initiated WhatsApp messages must use templates approved in WhatsApp Manager.
 * Create each one (category: Utility) with exactly this body and name.
 */
export const WHATSAPP_TEMPLATES = {
  corisio_store_new_order:
    "You have a new paid order, {{1}}, at {{2}}. Total: {{3}}. Collection: {{4}}. Open your dashboard to process it.",
  corisio_picker_assigned:
    "Hello {{1}}, {{2}} asked you to pick up order {{3}} from {{4}}. Your pickup reference is {{5}}. Share it with the store only when collecting.",
  corisio_order_ready:
    "Order {{1}} is ready for pickup at {{2}}. Please go with your pickup reference.",
  corisio_order_collected:
    "Your order {{1}} from {{2}} was collected by {{3}}. Contact support if this was not expected.",
} as const;

export type WhatsappTemplateName = keyof typeof WHATSAPP_TEMPLATES;

export type WhatsappMessage = { template: WhatsappTemplateName; params: string[] };

/** The same text the recipient sees, for the notification log. */
export function renderWhatsapp({ template, params }: WhatsappMessage) {
  return WHATSAPP_TEMPLATES[template].replace(/\{\{(\d+)\}\}/g, (_, n) => params[Number(n) - 1] ?? "");
}
