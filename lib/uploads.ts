import { mkdir, writeFile } from "fs/promises";
import { randomUUID } from "crypto";
import path from "path";

// Attachments live under public/uploads, served as static files by Next. In
// production that directory is a symlink to /srv/communication/shared/uploads
// (see deploy/remote-deploy.sh), so uploads survive a release swap.
const UPLOAD_DIR = path.join(process.cwd(), "public", "uploads");

export type SavedUpload = {
  mediaUrl: string;
  mediaMimeType: string;
  mediaFilename: string;
};

/**
 * Writes the file under a random name (keeping the extension, which is what
 * the browser and LinkedIn use to guess the type) and returns the fields the
 * Post row stores.
 */
export async function saveUpload(file: File): Promise<SavedUpload> {
  const bytes = Buffer.from(await file.arrayBuffer());
  const ext = path.extname(file.name);
  const filename = `${randomUUID()}${ext}`;

  await mkdir(UPLOAD_DIR, { recursive: true });
  await writeFile(path.join(UPLOAD_DIR, filename), bytes);

  return {
    mediaUrl: `/uploads/${filename}`,
    mediaMimeType: file.type || "application/octet-stream",
    mediaFilename: file.name,
  };
}
