import { timingSafeEqual } from "node:crypto";
import { createClient } from "@supabase/supabase-js";

const PRODUCT = "LkwukHxvXDvTI1OwYDP4bw==";
const reply = (status, message) => Response.json({ message }, { status });
const events = new Set(["cancellation", "subscription_ended", "subscription_restarted"]);
const states = new Map([
  ["alive", "ativa"], ["pending_cancellation", "cancelada"],
  ["pending_failure", "ativa"], ["payment_method_update_required", "ativa"],
  ["failed_payment", "expirada"], ["fixed_subscription_period_ended", "expirada"],
  ["cancelled", "expirada"]
]);

export default async function handler(request) {
  if (request.method !== "POST") return reply(405, "Method not allowed");
  const { GUMROAD_RESOURCE_SECRET: secret, GUMROAD_ACCESS_TOKEN: token,
    VITE_SUPABASE_URL: url, SUPABASE_SECRET_KEY: key } = process.env;
  if (!secret || secret.length < 32 || !token || !url || !key)
    return reply(503, "Configuration incomplete");
  const supplied = Buffer.from(new URL(request.url).searchParams.get("secret") || "");
  const expected = Buffer.from(secret);
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected))
    return reply(404, "Not found");
  try {
    const raw = await request.text();
    const event = request.headers.get("content-type")?.includes("application/json")
      ? JSON.parse(raw) : Object.fromEntries(new URLSearchParams(raw));
    if (!events.has(event.resource_name)) return reply(200, "Event ignored");
    if (event.product_id && event.product_id !== PRODUCT) return reply(200, "Other product ignored");
    if (event.test === true || event.test === "true" || event.test === "1")
      return reply(200, "Test ignored");
    if (typeof event.subscription_id !== "string" || !event.subscription_id)
      return reply(422, "Missing subscription ID");
    const verifiedAt = new Date().toISOString();
    const response = await fetch("https://api.gumroad.com/v2/subscribers/" + encodeURIComponent(event.subscription_id), {
      headers: { Authorization: "Bearer " + token }, signal: AbortSignal.timeout(2500)
    });
    if (!response.ok) return reply(503, "Subscription verification unavailable");
    const { success, subscriber } = await response.json();
    if (!success || !subscriber || subscriber.id !== event.subscription_id)
      return reply(503, "Subscription verification failed");
    if (subscriber.product_id !== PRODUCT) return reply(200, "Other product ignored");
    const status = states.get(subscriber.status);
    if (!status) return reply(503, "Unrecognized subscription status");
    const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data, error } = await db.rpc("atualizar_status_gumroad", {
      p_assinatura: subscriber.id, p_status: status, p_verificado_em: verifiedAt
    });
    if (error) { console.error("Gumroad status update failed", error.code); return reply(503, "Database unavailable"); }
    console.info("Gumroad subscription status verified", status, "rows:", data?.alteradas);
    return reply(200, "Subscription verified");
  } catch { return reply(503, "Temporary processing failure"); }
}
