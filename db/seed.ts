// Seed a migrated PostgreSQL database.  Run after `npm run db:migrate`:
//
//   npm run db:seed              # owner + settings + catalogue + homepage
//   npm run db:seed -- --demo    # …plus sample customers/orders/bookings (dev/CI only)
//
// Needs DATABASE_URL. Every step is idempotent and only fills what is empty,
// so it is safe to re-run against a database that already holds live data:
//   * owner/staff accounts  — created only if that email does not exist
//   * settings, promo FIRST15 — ON CONFLICT DO NOTHING
//   * catalogue             — only when the products table is empty
//   * homepage defaults     — only when homepage_blocks is empty
//   * demo data (--demo)    — only when the orders table is empty; refused
//                             when NODE_ENV=production
//
// Owner account: set SEED_OWNER_EMAIL + SEED_OWNER_PASSWORD (>= 10 chars).
// There is deliberately NO default password. Optional staff account:
// SEED_STAFF_EMAIL + SEED_STAFF_PASSWORD.
import postgres from "postgres";
import bcrypt from "bcryptjs";
import { PRODUCTS } from "../lib/products";
import { CAT_DATA, SUBCATS } from "../lib/subcats";
import { DEFAULT_SETTINGS, HOME_SECTIONS, HOMEPAGE_BLOCKS } from "./seed-data";

type Tx = postgres.TransactionSql;

const MIN_PASSWORD = 10;
const PREMIUM_SLUGS = [
  "heritage-three-piece",
  "black-tie-tuxedo",
  "festive-sherwani",
  "aria-pant-suit",
  "embroidered-lehenga",
  "raw-silk-saree",
];

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set.");
  process.exit(1);
}
const withDemo = process.argv.includes("--demo");
if (withDemo && process.env.NODE_ENV === "production") {
  console.error("--demo is refused when NODE_ENV=production (it inserts fake orders).");
  process.exit(1);
}

const db = postgres(url, { max: 1, prepare: false, onnotice: () => {} });

async function count(t: Tx, table: string): Promise<number> {
  const [r] = await t.unsafe(`SELECT count(*)::int AS n FROM ${table}`);
  return Number(r.n);
}

async function seedUser(
  t: Tx,
  role: "owner" | "staff",
  email: string | undefined,
  password: string | undefined,
  name: string,
): Promise<void> {
  if (!email) {
    if (role === "owner" && (await count(t, "users WHERE role = 'owner'")) === 0) {
      throw new Error(
        "No owner account exists. Set SEED_OWNER_EMAIL and SEED_OWNER_PASSWORD and re-run.",
      );
    }
    return;
  }
  const lower = email.trim().toLowerCase();
  const [existing] = await t`SELECT id FROM users WHERE email = ${lower}`;
  if (existing) {
    console.log(`  = ${role} ${lower} already exists (password unchanged)`);
    return;
  }
  if (!password || password.length < MIN_PASSWORD) {
    throw new Error(`SEED_${role.toUpperCase()}_PASSWORD must be at least ${MIN_PASSWORD} characters.`);
  }
  const hash = await bcrypt.hash(password, 12);
  await t`INSERT INTO users (email, password_hash, name, role)
          VALUES (${lower}, ${hash}, ${name}, ${role})`;
  console.log(`  + ${role} ${lower}`);
}

async function seedSettings(t: Tx): Promise<void> {
  for (const [key, value] of DEFAULT_SETTINGS) {
    await t`INSERT INTO settings (key, value) VALUES (${key}, ${value})
            ON CONFLICT (key) DO NOTHING`;
  }
  // First-order 15% code promised by the homepage promo modal.
  await t`INSERT INTO promotions (code, type, value, min_total, usage_limit, status, description, first_order_only)
          VALUES ('FIRST15', 'percent', 15, 0, NULL, 'active',
                  '15% off your first order — one-time per customer', 1)
          ON CONFLICT (code) DO NOTHING`;
}

async function seedCatalogue(t: Tx): Promise<void> {
  if ((await count(t, "products")) > 0) {
    console.log("  = catalogue already present (skipped)");
    return;
  }
  for (const p of PRODUCTS) {
    await t`
      INSERT INTO products (
        slug, name, cat, cat_link, price, sale_price, line,
        sizes_json, features_json, spec_json, note, fit, fabric,
        occasion, badge, gender, category, sub, kind, status, description
      ) VALUES (
        ${p.slug}, ${p.name}, ${p.cat}, ${p.catLink}, ${p.price}, ${p.salePrice ?? null}, ${p.line},
        ${JSON.stringify(p.sizes ?? [])}, ${JSON.stringify(p.features ?? [])}, ${JSON.stringify(p.spec ?? [])},
        ${p.note ?? ""}, ${p.fit}, ${p.fabric},
        ${p.occasion}, ${p.badge}, ${p.gender}, ${p.category}, ${p.sub ?? null},
        ${p.kind === "fabric" ? "fabric" : "tailored"}, 'active', ${p.description ?? null}
      )`;

    // Inventory rows from sizes[]; "-oos" suffix → out-of-stock marker.
    for (const raw of p.sizes ?? []) {
      const oos = raw.endsWith("-oos");
      const size = oos ? raw.slice(0, -4) : raw;
      await t`INSERT INTO inventory (product_slug, size, stock, oos_flag)
              VALUES (${p.slug}, ${size}, ${oos ? 0 : 6}, ${oos ? 1 : 0})
              ON CONFLICT (product_slug, size) DO NOTHING`;
    }

    if (p.kind === "fabric" && p.fabricMeta) {
      const m = p.fabricMeta;
      await t`INSERT INTO fabric_meta
                (product_slug, width_inches, gsm, composition, care, origin, stock_meters_total)
              VALUES (${p.slug}, ${m.widthInches}, ${m.gsm}, ${m.composition}, ${m.care}, ${m.origin}, ${m.stockMeters})
              ON CONFLICT (product_slug) DO NOTHING`;
      const variants =
        p.colourVariants ?? (p.colour ? [{ name: p.colour, hex: p.colourHex ?? "#000000" }] : []);
      const baseStock = Math.max(1, Math.floor((m.stockMeters ?? 0) / Math.max(variants.length, 1)));
      for (const [i, v] of variants.entries()) {
        const stock = baseStock + (i === 0 ? m.stockMeters % variants.length : 0);
        await t`INSERT INTO fabric_colours (product_slug, name, hex, stock_meters, image_dir, sort_order)
                VALUES (${p.slug}, ${v.name}, ${v.hex}, ${stock}, ${`${p.slug}/${v.name.toLowerCase()}`}, ${i})`;
      }
    }
  }

  for (const slug of PREMIUM_SLUGS) {
    await t`INSERT INTO product_meta (product_slug, is_premium)
            SELECT slug, 1 FROM products WHERE slug = ${slug}
            ON CONFLICT (product_slug) DO UPDATE SET is_premium = 1`;
  }

  // Top-level categories, then sub-categories under men/women.
  let order = 0;
  for (const slug of Object.keys(CAT_DATA)) {
    await t`INSERT INTO categories (parent_id, name, slug, gender, kind, sort_order)
            VALUES (NULL, ${CAT_DATA[slug].title}, ${slug}, NULL, NULL, ${order++})`;
  }
  for (const gender of Object.keys(SUBCATS)) {
    const [parent] = await t`SELECT id FROM categories WHERE slug = ${gender} AND parent_id IS NULL`;
    if (!parent) continue;
    let so = 0;
    for (const sub of Object.keys(SUBCATS[gender])) {
      await t`INSERT INTO categories (parent_id, name, slug, gender, kind, sort_order)
              VALUES (${parent.id}, ${SUBCATS[gender][sub].title}, ${sub}, ${gender}, NULL, ${so++})`;
    }
  }

  for (const s of HOME_SECTIONS) {
    await t`INSERT INTO home_sections
              (key, title, kicker, body, image_path, link_text, link_href, sort_order, enabled, extras_json)
            VALUES (${s[0]}, ${s[1]}, ${s[2]}, ${s[3]}, ${s[4]}, ${s[5]}, ${s[6]}, ${s[7]}, 1, NULL)
            ON CONFLICT (key) DO NOTHING`;
  }
  console.log(`  + catalogue: ${PRODUCTS.length} products, categories, home sections`);
}

async function seedHomepage(t: Tx): Promise<void> {
  if ((await count(t, "homepage_blocks")) > 0) {
    console.log("  = homepage blocks already present (skipped)");
    return;
  }
  for (const [type, title, kicker, cfg, order] of HOMEPAGE_BLOCKS) {
    await t`INSERT INTO homepage_blocks (type, title, kicker, config_json, sort_order, enabled)
            VALUES (${type}, ${title}, ${kicker}, ${JSON.stringify(cfg)}, ${order}, 1)`;
  }

  const banners: Array<[string, string, string, string, string, string, number]> = [
    ["The Heritage Three-Piece", "Wedding-day tailoring, eight hours on the body.", "Shop the edit",
      "/collection?c=men&sub=wedding-suits", "/generated/_hero/premium.webp", "left", 10],
    ["Festive Edit · 2026", "From haldi to reception, in seven days.", "Shop festive",
      "/collection?c=festive", "/generated/_sections/editorial-wedding.webp", "center", 20],
    ["Made-to-measure", "Choose your cloth. Get measured. Receive in seven days.", "Begin a fitting",
      "/bespoke", "/generated/_sections/atelier.webp", "right", 30],
  ];
  for (const [title, subtitle, btn, href, img, align, so] of banners) {
    await t`INSERT INTO banners (title, subtitle, button_text, button_href, image_path, mobile_image_path,
                                 text_align, text_color, status, enabled, sort_order)
            VALUES (${title}, ${subtitle}, ${btn}, ${href}, ${img}, ${img}, ${align}, 'light', 'published', 1, ${so})`;
  }

  await t`INSERT INTO notices (type, body, link_href, link_text, priority, dismissable, enabled, target_paths)
          VALUES ('scroll',
                  'Free shipping over ₹5,000 · Made-to-measure in seven days · Lifetime mending on tailoring',
                  '/bespoke', 'Begin a fitting', 100, 0, 1, '*')`;

  // Default sidebar filters for the Men collection. Other categories have
  // none until an operator configures them.
  const [men] = await t`SELECT id FROM categories WHERE slug = 'men' AND parent_id IS NULL`;
  if (men) {
    const filters: Array<[string, string, string, string[]]> = [
      ["Fit", "fit", "checkbox", ["Slim", "Tailored", "Regular", "Relaxed"]],
      ["Fabric", "fabric", "checkbox", ["Wool", "Linen", "Cotton", "Silk", "Velvet"]],
      ["Occasion", "occasion", "checkbox", ["Wedding", "Boardroom", "Black Tie", "Festive", "Casual"]],
      ["Size", "sizes_json", "size", ["36", "38", "40", "42", "44", "46", "XS", "S", "M", "L", "XL", "XXL"]],
    ];
    for (const [i, [name, field, type, options]] of filters.entries()) {
      const [f] = await t`
        INSERT INTO category_filters (category_id, name, field_key, filter_type, sort_order)
        VALUES (${men.id}, ${name}, ${field}, ${type}, ${i})
        ON CONFLICT (category_id, name) DO UPDATE SET name = excluded.name
        RETURNING id`;
      for (const [j, value] of options.entries()) {
        await t`INSERT INTO filter_options (filter_id, value, label, color_hex, sort_order)
                VALUES (${f.id}, ${value}, NULL, NULL, ${j})
                ON CONFLICT (filter_id, value) DO NOTHING`;
      }
    }
  }
  console.log("  + homepage blocks, banners, notice, Men filters");
}

// ── Demo data (dev / CI only) ──────────────────────────────────────────────
const FIRST = ["Aarav", "Vihaan", "Kabir", "Reyansh", "Aditya", "Arjun", "Aisha", "Anaya", "Diya", "Kiara", "Myra", "Saanvi"];
const LAST = ["Mehta", "Kapoor", "Iyer", "Banerjee", "Shah", "Reddy", "Singh", "Khan", "Bose", "Sharma"];
const CITIES = ["Delhi NCR", "Mumbai", "Bangalore", "Hyderabad", "Pune", "Chennai", "Kolkata", "Jaipur"];
const SERVICES = ["Bespoke Suit", "Custom Sherwani", "Tailored Shirts", "Alterations", "Just exploring"];
const STATUSES = ["new", "confirmed", "in_atelier", "shipped", "fulfilled", "cancelled"];
const BOOKING_STATUSES = ["new", "contacted", "scheduled", "done", "closed"];
const SIZES = ["36", "38", "40", "42", "44", "S", "M", "L", "XL"];
const pick = <T,>(a: readonly T[], i: number): T => a[i % a.length];
const daysAgo = (d: number): Date => new Date(Date.now() - d * 86_400_000);

async function seedDemo(t: Tx): Promise<void> {
  if ((await count(t, "orders")) > 0) {
    console.log("  = orders already present (demo data skipped)");
    return;
  }
  const customerIds: number[] = [];
  for (let i = 0; i < 18; i++) {
    const fn = pick(FIRST, i + 3);
    const ln = pick(LAST, i + 7);
    const [c] = await t`
      INSERT INTO customers (email, first_name, last_name, phone, city, total_orders, total_spent, created_at)
      VALUES (${`${fn}.${ln}.${i}@example.com`.toLowerCase()}, ${fn}, ${ln},
              ${`+91 9${String(800000000 + i * 11337).slice(-9)}`}, ${pick(CITIES, i)}, 0, 0, ${daysAgo(120 - i * 4)})
      ON CONFLICT (email) DO UPDATE SET first_name = excluded.first_name
      RETURNING id`;
    customerIds.push(Number(c.id));
  }

  const skus = await t<{ slug: string; price: number; sale_price: number | null; kind: string }[]>`
    SELECT slug, price, sale_price, kind FROM products WHERE status = 'active' ORDER BY slug LIMIT 12`;
  for (let i = 0; i < 25; i++) {
    const created = daysAgo(Math.floor((i * 90) / 25));
    const id = `WK-${1000 + i}`;
    const customerId = pick(customerIds, i);
    const status = pick(STATUSES, i + (i % 3 === 0 ? 4 : 0));
    const items = Array.from({ length: 1 + (i % 3) }, (_, j) => {
      const sku = pick(skus, i * 7 + j * 11);
      return { sku, unit: sku.sale_price ?? sku.price, size: sku.kind === "fabric" ? null : pick(SIZES, i + j) };
    });
    const subtotal = items.reduce((s, it) => s + it.unit, 0);
    const tax = Math.round(subtotal * 0.05);
    await t`INSERT INTO orders (id, customer_id, status, subtotal, tax, total, currency, notes, created_at, updated_at)
            VALUES (${id}, ${customerId}, ${status}, ${subtotal}, ${tax}, ${subtotal + tax}, 'INR',
                    ${i % 6 === 0 ? "Customer requested expedited fitting." : null}, ${created}, ${created})`;
    for (const it of items) {
      await t`INSERT INTO order_items (order_id, product_slug, qty, unit_price, size, colour, is_fabric)
              VALUES (${id}, ${it.sku.slug}, 1, ${it.unit}, ${it.size},
                      ${it.sku.kind === "fabric" ? "Charcoal" : null}, ${it.sku.kind === "fabric" ? 1 : 0})`;
    }
    if (status !== "cancelled") {
      await t`UPDATE customers SET total_orders = total_orders + 1, total_spent = total_spent + ${subtotal + tax}
              WHERE id = ${customerId}`;
    }
  }

  for (let i = 0; i < 6; i++) {
    const fn = pick(FIRST, i + 11);
    const ln = pick(LAST, i + 5);
    await t`INSERT INTO bookings (first_name, last_name, phone, email, city, service, message, status, source, created_at)
            VALUES (${fn}, ${ln}, ${`+91 9${String(820000000 + i * 23999).slice(-9)}`},
                    ${`${fn.toLowerCase()}.${i}@example.com`}, ${pick(CITIES, i + 2)}, ${pick(SERVICES, i)},
                    ${i % 2 === 0 ? "Looking for a wedding three-piece by mid-October." : null},
                    ${pick(BOOKING_STATUSES, i)}, 'web', ${daysAgo(i * 3)})`;
  }

  const promos: Array<[string, string, number, Date | null, Date | null, number, number | null, string]> = [
    ["WEDDING24", "percent", 10, daysAgo(30), daysAgo(-30), 25000, 200, "Wedding-season 10% off, min cart ₹25,000"],
    ["FESTIVE", "percent", 15, daysAgo(60), daysAgo(-15), 40000, 100, "Festive sherwani / lehenga 15% off"],
    ["FREESHIP", "free_ship", 0, null, null, 5000, null, "Free shipping over ₹5,000"],
  ];
  for (const [code, type, value, starts, ends, min, limit, desc] of promos) {
    await t`INSERT INTO promotions (code, type, value, starts_at, ends_at, min_total, usage_limit, status, description)
            VALUES (${code}, ${type}, ${value}, ${starts}, ${ends}, ${min}, ${limit}, 'active', ${desc})
            ON CONFLICT (code) DO NOTHING`;
  }
  console.log("  + demo: 18 customers, 25 orders, 6 bookings, 3 promo codes");
}

async function main(): Promise<void> {
  try {
    const [m] = await db`SELECT count(*)::int AS n FROM schema_migrations`.catch(() => [{ n: 0 }]);
    if (!m?.n) throw new Error("Database is not migrated. Run `npm run db:migrate` first.");

    await db.begin(async (t) => {
      console.log("seeding…");
      await seedUser(t, "owner", process.env.SEED_OWNER_EMAIL, process.env.SEED_OWNER_PASSWORD,
        process.env.SEED_OWNER_NAME ?? "Owner");
      await seedUser(t, "staff", process.env.SEED_STAFF_EMAIL, process.env.SEED_STAFF_PASSWORD,
        process.env.SEED_STAFF_NAME ?? "Staff");
      await seedSettings(t);
      await seedCatalogue(t);
      await seedHomepage(t);
      if (withDemo) await seedDemo(t);
    });
    console.log("seed complete");
  } catch (err) {
    console.error("seed failed:", (err as Error).message);
    process.exitCode = 1;
  } finally {
    await db.end({ timeout: 5 });
  }
}

void main();
