// src/cloudinary/cloudinary.service.ts
import { BadRequestException, Injectable } from '@nestjs/common';
import { v2 as cloudinary } from 'cloudinary';
import { Readable } from 'stream';
import { isImage } from '../common/utils/image-signature.js';

@Injectable()
export class CloudinaryService {
  constructor() {
    cloudinary.config({
      cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
      api_key: process.env.CLOUDINARY_API_KEY,
      api_secret: process.env.CLOUDINARY_API_SECRET,
    });
  }

  // Upload one file → returns the URL
  async upload(file: Express.Multer.File, folder = 'corisio'): Promise<string> {
    // Judge the file by its bytes; the client's Content-Type can say anything.
    if (!isImage(file.buffer)) {
      throw new BadRequestException('Only JPEG, PNG, WebP, GIF or AVIF images are allowed');
    }
    return new Promise((resolve, reject) => {
      const stream = cloudinary.uploader.upload_stream(
        { folder, resource_type: 'image' },
        (err, result) => {
          if (err || !result) return reject(err);
          resolve(result.secure_url);
        },
      );
      Readable.from(file.buffer).pipe(stream);
    });
  }

  // Upload many files → returns array of URLs
  async uploadMany(files: Express.Multer.File[], folder = 'corisio'): Promise<string[]> {
    return Promise.all(files.map((f) => this.upload(f, folder)));
  }

  // Delete by public ID
  async delete(publicId: string, type: 'image' | 'raw' | 'video' = 'image') {
    return cloudinary.uploader.destroy(publicId, { resource_type: type });
  }
}