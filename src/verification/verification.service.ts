import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { VerificationDocumentType } from "../generated/prisma/enums.js";
import { DatabaseService } from "../database/database.service.js";
import { DocumentStorageService } from "./document-storage.service.js";
import { detectFile } from "./file-signature.util.js";
import { buildVerification, isEditable, VERIFICATION_SELECT } from "./verification.serializer.js";
import { DOCUMENT_CONFIG, MAX_DOCUMENT_BYTES } from "./verification.config.js";

export function parseDocumentType(raw: string): VerificationDocumentType {
  const t = raw?.toUpperCase() as VerificationDocumentType;
  if (!(Object.values(VerificationDocumentType) as string[]).includes(t)) throw new BadRequestException("Unknown document type");
  return t;
}

/** Store owner side of verification: upload documents, then send them for review. */
import { OrderAlertsService } from "../order-alerts/order-alerts.service.js";

@Injectable()
export class VerificationService {
  private readonly logger = new Logger(VerificationService.name);
  constructor(
    private alerts: OrderAlertsService,
    private db: DatabaseService,
    private storage: DocumentStorageService,
  ) {}

  private async member(userId: string, storeId: string, ownerOnly: boolean) {
    const m = await this.db.storeMember.findFirst({ where: { userId, storeId, status: "ACTIVE" } });
    if (!m) throw new ForbiddenException("Not a member of this store");
    if (ownerOnly && m.role !== "OWNER") throw new ForbiddenException("Only the store owner can change verification documents");
  }

  private async view(storeId: string) {
    const [store, docs] = await Promise.all([
      this.db.store.findUnique({ where: { id: storeId }, select: VERIFICATION_SELECT }),
      this.db.storeDocument.findMany({ where: { storeId } }),
    ]);
    if (!store) throw new NotFoundException("Store not found");
    return buildVerification(store, docs, this.storage);
  }

  async get(userId: string, storeId: string) {
    await this.member(userId, storeId, false);
    return this.view(storeId);
  }

  async upload(userId: string, storeId: string, rawType: string, file?: Express.Multer.File) {
    await this.member(userId, storeId, true);
    const type = parseDocumentType(rawType);
    if (!file?.buffer?.length) throw new BadRequestException("No file provided");
    if (file.size > MAX_DOCUMENT_BYTES) throw new BadRequestException("That file is over 10 MB");

    // What the file really is decides whether we accept it, not what the browser claims.
    const detected = detectFile(file.buffer);
    if (!detected) throw new BadRequestException("Use a PDF, JPG, PNG or WebP file");

    const store = await this.db.store.findUniqueOrThrow({ where: { id: storeId }, select: { id: true, status: true, verificationState: true } });
    if (!isEditable(store)) throw new ConflictException("Documents can't be changed right now");
    const existing = await this.db.storeDocument.findUnique({ where: { storeId_type: { storeId, type } } });
    if (existing?.status === "APPROVED") throw new ConflictException("This document is already approved");

    const stored = await this.storage.upload(file.buffer, storeId);
    const data = {
      status: "UPLOADED" as const, note: null, fileName: (file.originalname || `${type}.${detected.ext}`).slice(0, 200),
      mimeType: detected.mime, sizeBytes: file.size, storageKey: stored.key, storageResourceType: stored.resourceType,
      storageFormat: stored.format, uploadedById: userId, uploadedAt: new Date(), reviewedAt: null, reviewedById: null,
    };
    await this.db.storeDocument.upsert({
      where: { storeId_type: { storeId, type } },
      update: data,
      create: { storeId, type, ...data },
    });

    // The replaced file is deleted only after the new one is safely saved.
    if (existing) {
      this.storage
        .delete({ key: existing.storageKey, resourceType: existing.storageResourceType, format: existing.storageFormat })
        .catch((e) => this.logger.warn(`Couldn't delete the replaced document: ${(e as Error).message}`));
    }
    return this.view(storeId);
  }

  async remove(userId: string, storeId: string, rawType: string) {
    await this.member(userId, storeId, true);
    const type = parseDocumentType(rawType);
    const store = await this.db.store.findUniqueOrThrow({ where: { id: storeId }, select: { status: true, verificationState: true } });
    if (!isEditable(store)) throw new ConflictException("Documents can't be changed right now");
    const doc = await this.db.storeDocument.findUnique({ where: { storeId_type: { storeId, type } } });
    if (!doc) throw new NotFoundException("No such document");
    if (doc.status === "APPROVED") throw new ConflictException("An approved document can't be removed");

    await this.db.storeDocument.delete({ where: { id: doc.id } });
    this.storage
      .delete({ key: doc.storageKey, resourceType: doc.storageResourceType, format: doc.storageFormat })
      .catch((e) => this.logger.warn(`Couldn't delete the document file: ${(e as Error).message}`));
    return this.view(storeId);
  }

  async submit(userId: string, storeId: string) {
    await this.member(userId, storeId, true);
    const view = await this.view(storeId);
    if (!view.canSubmit) {
      throw new BadRequestException("Upload every required document and fix any that were flagged before sending");
    }

    const now = new Date();
    await this.db.$transaction(async (tx) => {
      // Only moves forward from an editable state (a double click can't submit twice).
      const res = await tx.store.updateMany({
        where: { id: storeId, OR: [{ status: "REJECTED" }, { verificationState: { in: ["NOT_SUBMITTED", "NEEDS_INFO"] } }], NOT: { status: { in: ["SUSPENDED", "CLOSED", "ACTIVE"] } } },
        data: {
          verificationState: "IN_REVIEW", verificationSubmittedAt: now, verificationNote: null,
          // a rejected store goes back into the queue
          status: "PENDING", statusReason: null, statusChangedAt: now,
        },
      });
      if (res.count === 0) throw new ConflictException("These documents were already sent for review");
      await tx.auditLog.create({
        data: { storeId, actorId: userId, action: "store.verification_submit", entityType: "Store", entityId: storeId, after: { status: "pending", verification: "in_review" } },
      });
    });
    void this.alerts.verificationSubmitted(storeId);
    return this.view(storeId);
  }

  /** Document types in config order (used by the admin side too). */
  static readonly types = DOCUMENT_CONFIG.map((c) => c.type);
}
