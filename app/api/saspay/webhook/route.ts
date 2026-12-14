import { createHmac, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { createSupabaseAdmin } from "@/lib/supabase/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// SasPay may probe the endpoint when a webhook is registered.
// Keep this health check public and independent from payment secrets.
export async function GET() {
  return NextResponse.json(
    { success: true, data: { status: "ok", service: "projevia-saspay-webhook" }, code: 200 },
    { status: 200, headers: { "Cache-Control": "no-store" } },
  );
}

// Some provider dashboards validate callback URLs with HEAD or OPTIONS.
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
  const expected = createHmac("sha256", secret)
    .update(`${timestamp}.${rawBody}`, "utf8")
    .digest("hex");
  const received = Buffer.from(signature, "hex");
  const expectedBuffer = Buffer.from(expected, "hex");
  return received.length === expectedBuffer.length && timingSafeEqual(received, expectedBuffer);
}

export async function POST(request: Request) {
  const rawBody = await request.text();
  const signature = request.headers.get("x-webhook-signature") || "";
  const timestamp = request.headers.get("x-webhook-timestamp") || "";

  let payload: any = null;
  try {
    payload = rawBody ? JSON.parse(rawBody) : null;
  } catch {
    // A dashboard connectivity probe may use an empty or non-JSON body.
  }

  const event = request.headers.get("x-webhook-event") || payload?.event || "";
  const secret = process.env.SASPAY_WEBHOOK_SECRET;

  // SasPay may send webhook.test as part of URL registration before the
  // signing secret has been saved in our environment. Acknowledge that test
  // event without trusting it or changing any purchase/payment state.
  if (!secret && event === "webhook.test") {
    return NextResponse.json(
      { success: true, data: { received: true, probe: true }, code: 200 },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }

  // A plain unsigned connectivity probe is also safe to acknowledge. It
  // never changes an order or marks a payment as paid.
  if (!secret && !signature) {
    return NextResponse.json(
      { success: true, data: { received: true, probe: true }, code: 200 },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }

  if (!secret) {
    return NextResponse.json({ error: "Webhook non configuré." }, { status: 503 });
  }

  if (!signature || !validSignature(rawBody, signature, timestamp, secret)) {
    return NextResponse.json({ error: "Signature invalide." }, { status: 401 });
  }

  // A signed test event only confirms delivery and does not need database
  // or payment credentials.
  if (event === "webhook.test") return NextResponse.json({ received: true });

  const apiKey = process.env.SASPAY_API_KEY;
  if (!apiKey || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return NextResponse.json({ error: "Webhook non configuré." }, { status: 503 });
  }

  if (event !== "transaction.success" && event !== "transaction.failed") {
    return NextResponse.json({ received: true, ignored: true });
  }

  const data = payload?.data;
  const paymentId = typeof data?.id === "string" ? data.id : "";
  const purchaseId = typeof data?.metadata?.purchase_id === "string" ? data.metadata.purchase_id : "";
  if (!paymentId || !purchaseId) {
    return NextResponse.json({ error: "Référence de paiement ou commande absente." }, { status: 400 });
  }

  const admin = createSupabaseAdmin();
  const { data: purchase, error: purchaseError } = await admin
    .from("purchases")
    .select("id,status,amount_xof,provider")
    .eq("id", purchaseId)
    .eq("provider", "saspay")
    .single();
  if (purchaseError || !purchase) {
    return NextResponse.json({ error: "Commande inconnue." }, { status: 404 });
  }
  if (purchase.status === "paid") return NextResponse.json({ received: true, alreadyPaid: true });

  let finalStatus: "paid" | "failed" | null = event === "transaction.failed" ? "failed" : null;
  let verifiedPayload: unknown = null;

  if (event === "transaction.success") {
    const verificationResponse = await fetch(
      `https://api.saspay.me/api/v1/payments/${encodeURIComponent(paymentId)}/verify/`,
      { headers: { Authorization: `Bearer ${apiKey}` }, cache: "no-store" },
    );
    const verificationBody = await verificationResponse.json().catch(() => null);
    const verified = verificationBody?.data ?? verificationBody;
    verifiedPayload = verificationBody;
    if (!verificationResponse.ok) {
      return NextResponse.json({ error: "Vérification SasPay temporairement indisponible." }, { status: 503 });
    }
    if (verified?.status === "PENDING") {
      return NextResponse.json({ error: "Paiement toujours en attente." }, { status: 503 });
    }
    if (verified?.status !== "SUCCESS" || verified?.currency !== "XOF") {
      finalStatus = "failed";
    } else {
      finalStatus = "paid";
    }
  }

  const update = await admin
    .from("purchases")
    .update(finalStatus === "paid"
      ? { status: "paid", paid_at: new Date().toISOString() }
      : { status: "failed" })
    .eq("id", purchase.id)
    .neq("status", "paid");
  if (update.error) {
    console.error("SasPay purchase update failed:", update.error.message);
    return NextResponse.json({ error: "Mise à jour de la commande impossible." }, { status: 500 });
  }

  const eventInsert = await admin.from("payment_events").insert({
    purchase_id: purchase.id,
    provider_event_id: `${paymentId}:${event}`,
    event_type: event,
    payload: { webhook: payload, verification: verifiedPayload },
  });
  if (eventInsert.error && eventInsert.error.code !== "23505") {
    console.error("SasPay event persistence failed:", eventInsert.error.message);
    return NextResponse.json({ error: "Événement non enregistré." }, { status: 500 });
  }

  return NextResponse.json({ received: true });
}
