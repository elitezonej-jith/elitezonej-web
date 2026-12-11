import "server-only";
import fs from "node:fs/promises";
import path from "node:path";

/**
 * Local photo storage. Uploaded images live on the server's disk in
 * UPLOAD_DIR (default `<app>/storage`) and are served by `app/media/[...path]`
 * at `/media/<key>` — e.g. `/media/uploads/products/x.webp`.
 *
 * Why not `public/`: Next.js only serves files that were in `public/` at build
 * time, so anything uploaded after a deploy would 404. In Docker, mount a
 * persistent volume on UPLOAD_DIR (see docker-compose.yml).
 */
export const MEDIA_URL_PREFIX = "/media/";

export function uploadRoot(): string {
  return path.resolve(/*turbopackIgnore: true*/ process.env.UPLOAD_DIR || path.join(process.cwd(), "storage"));
}

const SAFE_KEY = /^[a-z0-9][a-z0-9._-]*(\/[a-z0-9][a-z0-9._-]*)*$/i;

/** Absolute path for a storage key, or null if the key could escape the root. */
export function resolveKey(key: string): string | null {
  if (!SAFE_KEY.test(key) || key.includes("..")) return null;
  const root = uploadRoot();
  const abs = path.resolve(root, key);
  return abs.startsWith(root + path.sep) ? abs : null;
}

/** `/media/uploads/a.webp` → `uploads/a.webp`; null for anything else. */
export function keyFromMediaUrl(url: string): string | null {
  if (!url.startsWith(MEDIA_URL_PREFIX)) return null;
  const key = url.slice(MEDIA_URL_PREFIX.length);
  return resolveKey(key) ? key : null;
}

export async function saveFile(key: string, data: Buffer): Promise<string> {
  const abs = resolveKey(key);
  if (!abs) throw new Error("Invalid storage key");
  await fs.mkdir(/*turbopackIgnore: true*/ path.dirname(abs), { recursive: true });
  // Write then rename so a reader never sees a half-written file.
  const tmp = `${abs}.${process.pid}.tmp`;
  await fs.writeFile(/*turbopackIgnore: true*/ tmp, data);
  await fs.rename(/*turbopackIgnore: true*/ tmp, abs);
  return MEDIA_URL_PREFIX + key;
}

export async function readFile(key: string): Promise<Buffer | null> {
  const abs = resolveKey(key);
  if (!abs) return null;
  try {
    return await fs.readFile(/*turbopackIgnore: true*/ abs);
  } catch {
    return null;
  }
}

export async function deleteFile(key: string): Promise<void> {
  const abs = resolveKey(key);
  if (!abs) return;
  await fs.unlink(/*turbopackIgnore: true*/ abs).catch(() => {});
}
