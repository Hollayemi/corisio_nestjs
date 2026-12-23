import { Injectable } from "@nestjs/common";
import { v2 as cloudinary } from "cloudinary";
import { Readable } from "node:stream";

export type StoredDocument = { key: string; resourceType: string; format: string | null };

/**
 * Private storage for identity documents. Files are uploaded as Cloudinary
 * "authenticated" assets: there is no public URL, and the only way to open one is a link
 * we sign per request that stops working after a few minutes.
 */
@Injectable()
export class DocumentStorageService {
  constructor() {
    cloudinary.config({
      cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
      api_key: process.env.CLOUDINARY_API_KEY,
      api_secret: process.env.CLOUDINARY_API_SECRET,
    });
  }

  upload(buffer: Buffer, folder: string): Promise<StoredDocument> {
    return new Promise((resolve, reject) => {
      const stream = cloudinary.uploader.upload_stream(
        { folder: `corisio/verification/${folder}`, type: "authenticated", resource_type: "auto", unique_filename: true, use_filename: false },
        (err, res) => {
          if (err || !res) return reject(err ?? new Error("Upload failed"));
          resolve({ key: res.public_id, resourceType: res.resource_type, format: res.format ?? null });
        },
      );
      Readable.from(buffer).pipe(stream);
    });
  }

  /** A link that opens the file for `ttlSeconds` and then stops working. */
  signedUrl(doc: StoredDocument, ttlSeconds = 600): string {
    return cloudinary.utils.private_download_url(doc.key, doc.format ?? "", {
      resource_type: doc.resourceType,
      type: "authenticated",
      expires_at: Math.floor(Date.now() / 1000) + ttlSeconds,
    });
  }

  async delete(doc: StoredDocument): Promise<void> {
    await cloudinary.uploader.destroy(doc.key, { resource_type: doc.resourceType, type: "authenticated" });
  }
}
