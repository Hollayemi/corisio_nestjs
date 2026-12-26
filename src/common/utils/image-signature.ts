/** True when the first bytes are those of a JPEG, PNG, GIF, WebP or AVIF image. */
export function isImage(buf: Buffer | undefined): boolean {
  if (!buf || buf.length < 12) return false;
  const ascii = (from: number, to: number) => buf.subarray(from, to).toString("latin1");
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return true;
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return true;
  if (ascii(0, 6) === "GIF87a" || ascii(0, 6) === "GIF89a") return true;
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return true;
  return ascii(4, 8) === "ftyp" && ["avif", "avis"].includes(ascii(8, 12));
}
