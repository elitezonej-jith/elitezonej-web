import { NextResponse, type NextRequest } from "next/server";
import { readFile, resolveKey } from "@/lib/storage/local";

// Serves uploaded photos from local storage (UPLOAD_DIR). Upload names carry a
// unique suffix, so a URL's content never changes and can be cached forever.
export const runtime = "nodejs";

const TYPES: Record<string, string> = {
  webp: "image/webp",
  avif: "image/avif",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
};

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ path: string[] }> },
): Promise<Response> {
  const { path } = await params;
  const key = path.join("/");
  const ext = key.split(".").pop()?.toLowerCase() ?? "";
  const type = TYPES[ext];
  if (!type || !resolveKey(key)) {
    return new NextResponse("Not found", { status: 404 });
  }
  const data = await readFile(key);
  if (!data) return new NextResponse("Not found", { status: 404 });
  return new NextResponse(new Uint8Array(data), {
    headers: {
      "Content-Type": type,
      "Content-Length": String(data.length),
      "Cache-Control": "public, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
