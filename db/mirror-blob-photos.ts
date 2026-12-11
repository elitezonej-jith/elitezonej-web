// One-time move of every photo from the Vercel Blob store to local storage,
// then repoint the database at the local copies.
//
//   BLOB_READ_WRITE_TOKEN=... DATABASE_URL=... npx tsx db/mirror-blob-photos.ts            # download only
//   BLOB_READ_WRITE_TOKEN=... DATABASE_URL=... npx tsx db/mirror-blob-photos.ts --rewrite  # + update DB
//
// Files go to UPLOAD_DIR (default ./storage) under the same path they had in
// Blob, e.g. storage/uploads/products/x.webp, served at /media/uploads/products/x.webp.
// Safe to re-run: files already on disk with the right size are skipped, and
// the database is only rewritten when EVERY referenced photo is on disk
// (otherwise the site would show broken images). Nothing is deleted from Blob.
import fs from "node:fs/promises";
import path from "node:path";
import postgres from "postgres";
import { list } from "@vercel/blob";

const BLOB_HOST_RE = /https:\/\/[a-z0-9]+\.public\.blob\.vercel-storage\.com\//g;
const BLOB_PREFIX_RE = /^https:\/\/[a-z0-9]+\.public\.blob\.vercel-storage\.com\//;

// Every column that stores photo links (found by scanning all text columns).
// audit_log is history and is left untouched.
const COLUMNS: Array<[table: string, column: string]> = [
  ["product_images", "image_path"],
  ["media_assets", "path"],
  ["banners", "image_path"],
  ["banners", "mobile_image_path"],
  ["homepage_blocks", "config_json"],
  ["settings", "value"],
];

const root = path.resolve(process.env.UPLOAD_DIR || path.join(process.cwd(), "storage"));
const rewrite = process.argv.includes("--rewrite");
const CONCURRENCY = 8;

async function main() {
  if (!process.env.BLOB_READ_WRITE_TOKEN) throw new Error("BLOB_READ_WRITE_TOKEN is not set.");
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set.");
  const sql = postgres(process.env.DATABASE_URL, { max: 2, onnotice: () => {} });

  try {
    // 1. Every photo URL the database actually uses.
    const used = new Set<string>();
    for (const [t, c] of COLUMNS) {
      const rows = await sql.unsafe(
        `SELECT "${c}"::text AS v FROM "${t}" WHERE "${c}"::text LIKE '%blob.vercel-storage.com%'`,
      );
      for (const r of rows) for (const m of String(r.v).matchAll(/https:\/\/[a-z0-9]+\.public\.blob\.vercel-storage\.com\/[^"'\s)\\]+/g)) used.add(m[0]);
    }
    console.log(`Database references ${used.size} Blob photos.`);

    // 2. Everything in the store (listing works even while the store is suspended).
    const blobs: Array<{ url: string; pathname: string; size: number }> = [];
    let cursor: string | undefined;
    do {
      const page = await list({ cursor, limit: 1000 });
      blobs.push(...page.blobs.map((b) => ({ url: b.url, pathname: b.pathname, size: b.size })));
      cursor = page.hasMore ? page.cursor : undefined;
    } while (cursor);
    console.log(`Blob store holds ${blobs.length} files.`);

    // 3. Download (skip files already present with the same size).
    let done = 0, skipped = 0;
    const failed: string[] = [];
    const queue = [...blobs];
    async function worker() {
      for (let b = queue.shift(); b; b = queue.shift()) {
        const abs = path.resolve(root, b.pathname);
        if (!abs.startsWith(root + path.sep)) { failed.push(`${b.pathname} (unsafe path)`); continue; }
        const st = await fs.stat(abs).catch(() => null);
        if (st && st.size === b.size) { skipped++; continue; }
        try {
          const res = await fetch(b.url, { headers: { Authorization: `Bearer ${process.env.BLOB_READ_WRITE_TOKEN}` } });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const buf = Buffer.from(await res.arrayBuffer());
          await fs.mkdir(path.dirname(abs), { recursive: true });
          await fs.writeFile(`${abs}.tmp`, buf);
          await fs.rename(`${abs}.tmp`, abs);
          done++;
          if (done % 100 === 0) console.log(`  downloaded ${done}…`);
        } catch (e) {
          failed.push(`${b.pathname} (${(e as Error).message})`);
        }
      }
    }
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
    console.log(`Downloaded ${done}, already present ${skipped}, failed ${failed.length}.`);
    if (failed.length) {
      console.log("First failures:\n  " + failed.slice(0, 10).join("\n  "));
      if (failed.some((f) => f.includes("HTTP 403"))) {
        console.log("403 = the Blob store is still suspended. Reactivate it in the Vercel dashboard and re-run.");
      }
    }

    // 4. Every referenced photo must now be on disk before the DB is touched.
    const missing: string[] = [];
    for (const u of used) {
      const rel = decodeURIComponent(u.replace(BLOB_PREFIX_RE, ""));
      const st = await fs.stat(path.resolve(root, rel)).catch(() => null);
      if (!st) missing.push(u);
    }
    console.log(`Referenced photos on disk: ${used.size - missing.length}/${used.size}.`);

    if (!rewrite) {
      console.log("Dry run for the database. Re-run with --rewrite to point it at /media/.");
      return;
    }
    if (missing.length) {
      console.log(`NOT rewriting the database: ${missing.length} referenced photos are missing.`);
      process.exitCode = 1;
      return;
    }
    await sql.begin(async (tx) => {
      for (const [t, c] of COLUMNS) {
        const r = await tx.unsafe(
          `UPDATE "${t}" SET "${c}" = regexp_replace("${c}"::text, $1, '/media/', 'g')
             WHERE "${c}"::text LIKE '%blob.vercel-storage.com%'`,
          [BLOB_HOST_RE.source],
        );
        console.log(`  ${t}.${c}: ${r.count} rows → /media/`);
      }
    });
    console.log("Database now points at local photos.");
  } finally {
    await sql.end();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
