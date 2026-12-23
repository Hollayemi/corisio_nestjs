import type { VerificationDocumentType } from "../generated/prisma/enums.js";

/**
 * The documents Corisio asks every store for. Kept as data so adding or relaxing a
 * requirement is a one-line change here, not a code change elsewhere.
 */
export const DOCUMENT_CONFIG: { type: VerificationDocumentType; label: string; hint: string; required: boolean }[] = [
  {
    type: "CAC_CERTIFICATE",
    label: "Business registration (CAC)",
    hint: "Your CAC certificate, or business name registration. Every page must be readable.",
    required: true,
  },
  {
    type: "OWNER_ID",
    label: "Owner's government ID",
    hint: "National ID, driver's licence, international passport or voter's card. Both sides if it has two.",
    required: true,
  },
  {
    type: "PROOF_OF_ADDRESS",
    label: "Proof of business address",
    hint: "A utility bill or bank statement from the last 3 months showing the business address.",
    required: true,
  },
];

export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;
