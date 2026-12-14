import { createHmac, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { createSupabaseAdmin } from "@/lib/supabase/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function success(data: Record<string, unknown>) {
  return NextResponse.json({ success: true, data, code: 200 }, { status: 200, headers: { "Cache-Control": "no-store" } });
}

export async function GET() {
  return success({ status: "ok", service: "projevia-saspay-webhook" });
}

export async function HEAD() {
  return new Response(null, { status: 200, headers: { "Cache-Control": "no-store" } });
}

export async function OPTIONS() {
  return new Response(null, {
    status: 204,
    headers: {
      "Allow": "GET, HEAD, POST, OPTIONS",
      "Access-Control-Allow-Methods": "GET, HEAD, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, X-Webhook-Signature, X-Webhook-Timestamp, X-Webhook-Event",
      "Cache-Control": "no-store",
    },
  });
}

function validSignature(rawBody: string, signature: string, timestamp: string, secret: string) {
  if (!/^\d+$/.test(timestamp)) return false;
  const seconds = Number(timestamp);
  if (!Number.isSafeInteger(seconds) || Math.abs(Date.now() / 1000 - seconds) > 300) return false;
  const expected = createHmac("sha256", secret).update(`${timestamp}.${rawBody}`, "utf8").digest("hex");
  const received = Buffer.from(signature, "hex");
  const expectedBuffer = Buffer.from(expected, "hex");
  return received.length === expectedBuffer.length && timingSafeEqual(received, expectedBuffer);
}

export async function POST(request: Request) {
  const rawBody = await request.text();
  const signature = request.headers.get("x-webhook-signature") || "";
  const timestamp = request.headers.get("x-webhook-timestamp") || "";
  const eventHeader = request.headers.get("x-webhook-event") || "";

  let payload: any;
  try {
    payload = rawBody ? JSON.parse(rawBody) : null;
  } catch {
    return NextResponse.json({ success: false, error: { message: "Corps JSON invalide.", code: "invalid_json" }, code: 400 }, { status: 400 });
  }

  const event = eventHeader || payload?.event || "";
  const secret = process.env.SASPAY_WEBHOOK_SECRET;

  // A connectivity test must not change any purchase state.
  if (event === "webhook.test" && !signature && !secret) return success({ received: true, probe: true });
  if (!secret) {
    return NextResponse.json({ success: false, error: { message: "Secret webhook non configuré.", code: "webhook_not_configured" }, code: 503 }, { status: 503 });
  }
  if (!signature || !validSignature(rawBody, signature, timestamp, secret)) {
    return NextResponse.json({ success: false, error: { message: "Signature webhook invalide.", code: "invalid_signature" }, code: 401 }, { status: 401 });
  }
  if (event === "webhook.test") return success({ received: true, test: true });
  if (event !== "transaction.success" && event !== "transaction.failed") return success({ received: true, ignored: true });

  const apiKey = process.env.SASPAY_API_KEY;
  if (!apiKey || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return NextResponse.json({ success: false, error: { message: "Configuration serveur incomplète.", code: "server_not_configured" }, code: 503 }, { status: 503 });
  }

  const data = payload?.data;
  const purchaseId = typeof data?.metadata?.purchase_id === "string" ? data.metadata.purchase_id : "";
  if (!purchaseId) {
    return NextResponse.json({ success: false, error: { message: "Référence de commande absente des métadonnées.", code: "purchase_reference_missing" }, code: 400 }, { status: 400 });
  }

  const admin = createSupabaseAdmin();
  const { data: purchase, error: purchaseError } = await admin
    .from("purchases")
    .select("id,status,amount_xof,provider,provider_reference")
    .eq("id", purchaseId)
    .eq("provider", "saspay")
    .single();

  if (purchaseError || !purchase) {
    return NextResponse.json({ success: false, error: { message: "Commande inconnue.", code: "purchase_not_found" }, code: 404 }, { status: 404 });
  }
  if (purchase.status === "paid") return success({ received: true, alreadyPaid: true });
  if (!purchase.provider_reference) {
    return NextResponse.json({ success: false, error: { message: "Référence de session absente.", code: "session_reference_missing" }, code: 409 }, { status: 409 });
  }

  // Checkout sessions must be verified through the checkout-session status endpoint,
  // not through /payments/{id}/verify/.
  const verificationResponse = await fetch(
    `https://api.saspay.me/api/v1/checkout-sessions/${encodeURIComponent(purchase.provider_reference)}/status/`,
    { headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" }, cache: "no-store" },
  );
  const verificationBody = await verificationResponse.json().catch(() => null);
  const verified = verificationBody?.data ?? verificationBody;
  if (!verificationResponse.ok) {
    return NextResponse.json({ success: false, error: { message: "Vérification de session SasPay indisponible.", code: "session_verification_failed" }, code: 503 }, { status: 503 });
  }

  const status = typeof verified?.status === "string" ? verified.status.toUpperCase() : "";
  const currency = typeof verified?.currency === "string" ? verified.currency.toUpperCase() : "";
  const amountValue = verified?.amount ?? verified?.charged;
  if (status === "PENDING") return success({ received: true, pending: true });
  if (status !== "SUCCESS" && status !== "FAILED") {
    return NextResponse.json({ success: false, error: { message: "Statut SasPay non reconnu.", code: "unknown_payment_status" }, code: 502 }, { status: 502 });
  }

  if (status === "SUCCESS") {
    if ((currency && currency !== "XOF") || (amountValue != null && Number(amountValue) !== Number(purchase.amount_xof))) {
      return NextResponse.json({ success: false, error: { message: "Montant ou devise de la session incorrect.", code: "payment_amount_mismatch" }, code: 409 }, { status: 409 });
    }
  }

  const { error: updateError } = await admin.from("purchases")
    .update(status === "SUCCESS" ? { status: "paid", paid_at: new Date().toISOString() } : { status: "failed" })
    .eq("id", purchase.id)
    .eq("status", "pending");
  if (updateError) {
    console.error("SasPay purchase update failed:", updateError.message);
    return NextResponse.json({ success: false, error: { message: "Mise à jour de la commande impossible.", code: "purchase_update_failed" }, code: 500 }, { status: 500 });
  }

  const eventInsert = await admin.from("payment_events").upsert({
    purchase_id: purchase.id,
    provider_event_id: `checkout-session:${purchase.provider_reference}:${event}`,
    event_type: event,
    payload: { webhook: payload, verification: verificationBody },
  }, { onConflict: "provider_event_id", ignoreDuplicates: true });
  if (eventInsert.error) {
    console.error("SasPay event persistence failed:", eventInsert.error.message);
    return NextResponse.json({ success: false, error: { message: "Événement non enregistré.", code: "event_persistence_failed" }, code: 500 }, { status: 500 });
  }

  return success({ received: true, paymentStatus: status });
}
