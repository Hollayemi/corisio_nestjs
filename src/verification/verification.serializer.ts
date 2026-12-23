import type { Prisma } from "../generated/prisma/client.js";
import { DocumentStorageService } from "./document-storage.service.js";
import { DOCUMENT_CONFIG } from "./verification.config.js";

export type StoreForVerification = Prisma.StoreGetPayload<{
  select: {
    id: true; status: true; statusReason: true; verificationState: true; verificationNote: true;
    verificationSubmittedAt: true; verificationReviewedAt: true;
    verificationReviewedBy: { select: { name: true } };
  };
}>;
export const VERIFICATION_SELECT = {
  id: true, status: true, statusReason: true, verificationState: true, verificationNote: true,
  verificationSubmittedAt: true, verificationReviewedAt: true,
  verificationReviewedBy: { select: { name: true } },
} as const;

/** Owners can change documents only before they're sent (or after being sent back or rejected). */
export function isEditable(store: Pick<StoreForVerification, "status" | "verificationState">) {
  if (store.status === "SUSPENDED" || store.status === "CLOSED" || store.status === "ACTIVE") return false;
  return store.status === "REJECTED" || store.verificationState === "NOT_SUBMITTED" || store.verificationState === "NEEDS_INFO";
}

/**
 * The verification screen's data, shared by the store owner and the platform admin.
 * Document links are signed per call and expire; the storage key never leaves the server.
 */
/** A link that can't be signed (storage hiccup, bad credentials) must not break the whole screen. */
function safeUrl(storage: DocumentStorageService, d: Prisma.StoreDocumentGetPayload<object>): string | null {
  try {
    return storage.signedUrl({ key: d.storageKey, resourceType: d.storageResourceType, format: d.storageFormat });
  } catch {
    return null;
  }
}

export function buildVerification(
  store: StoreForVerification,
  docs: Prisma.StoreDocumentGetPayload<object>[],
  storage: DocumentStorageService,
) {
  const byType = new Map(docs.map((d) => [d.type, d]));
  const documents = DOCUMENT_CONFIG.map((c) => {
    const d = byType.get(c.type);
    return {
      type: c.type.toLowerCase(),
      label: c.label,
      hint: c.hint,
      required: c.required,
      status: d ? (d.status.toLowerCase() as "uploaded" | "approved" | "changes_requested") : ("missing" as const),
      note: d?.status === "CHANGES_REQUESTED" ? d.note : null,
      fileName: d?.fileName ?? null,
      mimeType: d?.mimeType ?? null,
      sizeBytes: d?.sizeBytes ?? null,
      uploadedAt: d?.uploadedAt.toISOString() ?? null,
      url: d ? safeUrl(storage, d) : null,
    };
  });

  const complete = DOCUMENT_CONFIG.filter((c) => c.required).every((c) => byType.has(c.type));
  const noneFlagged = !docs.some((d) => d.status === "CHANGES_REQUESTED");

  return {
    storeId: store.id,
    storeStatus: store.status.toLowerCase(),
    statusReason: store.status === "REJECTED" || store.status === "SUSPENDED" ? store.statusReason : null,
    verification: store.verificationState.toLowerCase(),
    reviewNote: store.verificationState === "NEEDS_INFO" ? store.verificationNote : null,
    submittedAt: store.verificationSubmittedAt?.toISOString() ?? null,
    reviewedAt: store.verificationReviewedAt?.toISOString() ?? null,
    reviewedBy: store.verificationReviewedBy?.name ?? null,
    canSubmit: isEditable(store) && complete && noneFlagged,
    documents,
  };
}
