import { createHmac, timingSafeEqual } from "node:crypto";
import { createClient } from "@supabase/supabase-js";

const PRODUCT = "LkwukHxvXDvTI1OwYDP4bw==";
const reply = (status, message) => Response.json({ message }, { status });
const yes = v => v === true || v === "true" || v === "1";

export default async function handler(request) {
  if (request.method !== "POST") return reply(405, "Method not allowed");
  const { GUMROAD_WEBHOOK_SECRET: secret, GUMROAD_ACCESS_TOKEN: token,
    VITE_SUPABASE_URL: url, SUPABASE_SECRET_KEY: key } = process.env;
  if (!secret || !token || !url || !key) return reply(503, "Configuration incomplete");
  const raw = Buffer.from(await request.arrayBuffer());
  const header = request.headers.get("x-gumroad-signature") || "";
  const parts = Object.fromEntries(header.split(",").map(x => x.trim().split("=")));
  const { t, v1 } = parts;
  if (!/^\d+$/.test(t || "") || Math.abs(Date.now()/1000 - Number(t)) > 300 ||
      !/^[a-f0-9]{64}$/i.test(v1 || "")) return reply(400, "Invalid signature");
  const expected = createHmac("sha256", secret).update(t + ".").update(raw).digest();
  if (!timingSafeEqual(expected, Buffer.from(v1, "hex"))) return reply(400, "Invalid signature");
  let event;
  try {
    event = request.headers.get("content-type")?.includes("application/json")
      ? JSON.parse(raw.toString("utf8"))
      : Object.fromEntries(new URLSearchParams(raw.toString("utf8")));
  } catch { return reply(400, "Invalid payload"); }
  const isTest = yes(event.test);
  if (event.product_id && event.product_id !== PRODUCT) return reply(200, "Other product ignored");
  if (!event.sale_id) return reply(422, "Missing sale ID");
  try {
    const endpoint = new URL("https://api.gumroad.com/v2/sales/" + encodeURIComponent(event.sale_id));
    const response = await fetch(endpoint, { headers: { Authorization: "Bearer " + token }, signal: AbortSignal.timeout(2500) });
    if (!response.ok) return reply(503, "Sale verification unavailable");
    const { success, sale } = await response.json();
    if (!success || !sale || sale.id !== event.sale_id) return reply(503, "Sale verification failed");
    if (sale.product_id !== PRODUCT) return reply(200, "Sale ignored");
    if (isTest || yes(sale.test)) {
      console.info("Gumroad: signed test and sale API verified; no credits granted");
      return reply(200, "Signed test and API verified; no credits granted");
    }
    // No credits are granted until the atomic database migration is installed.
    const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
    const { error } = await db.rpc("processar_gumroad_venda", {
      p_venda: sale, p_tipo: event.resource_name || "sale"
    });
    if (error) { console.error("Gumroad database processing failed", error.code); return reply(503, "Database processing unavailable"); }
    return reply(200, "Event processed");
  } catch { return reply(503, "Temporary processing failure"); }
}
