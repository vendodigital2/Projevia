import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { createSupabaseAdmin } from "@/lib/supabase/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function fail(message: string, status: number) {
  return NextResponse.json({ error: message }, { status, headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  try {
    const apiKey = process.env.SASPAY_API_KEY;
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (!apiKey || !supabaseUrl || !anonKey || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
      return fail("La vérification du paiement n'est pas configurée.", 503);
    }

    const authorization = request.headers.get("authorization") || "";
    const token = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
    if (!token) return fail("Connectez-vous pour vérifier cet achat.", 401);

    const authClient = createClient(supabaseUrl, anonKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { data: authData, error: authError } = await authClient.auth.getUser(token);
    if (authError || !authData.user) return fail("Session invalide. Reconnectez-vous.", 401);

    const body = await request.json().catch(() => null);
    const purchaseId = typeof body?.purchaseId === "string" ? body.purchaseId : "";
    if (!purchaseId) return fail("Référence de commande absente.", 400);

    const admin = createSupabaseAdmin();
    const { data: purchase, error: purchaseError } = await admin
      .from("purchases")
      .select("id,user_id,product_id,amount_xof,status,provider,provider_reference")
      .eq("id", purchaseId)
      .eq("user_id", authData.user.id)
      .eq("provider", "saspay")
      .single();

    if (purchaseError || !purchase) return fail("Commande introuvable.", 404);
    if (purchase.status === "paid") {
      return NextResponse.json({ status: "SUCCESS", paid: true }, { headers: { "Cache-Control": "no-store" } });
    }
    if (purchase.status === "failed") {
      return NextResponse.json({ status: "FAILED", paid: false }, { headers: { "Cache-Control": "no-store" } });
    }
    if (!purchase.provider_reference) return fail("La référence SasPay de cette commande est absente.", 409);

    const verificationResponse = await fetch(
      `https://api.saspay.me/api/v1/checkout-sessions/${encodeURIComponent(purchase.provider_reference)}/status/`,
      { method: "GET", headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" }, cache: "no-store" },
    );
    const verificationBody = await verificationResponse.json().catch(() => null);
    const verified = verificationBody?.data ?? verificationBody;
    const sessionData = verified?.checkout_session ?? verified?.session ?? verified?.payment ?? verified;

    if (!verificationResponse.ok) {
      const upstreamMessage = verificationBody?.error?.message;
      return fail(
        typeof upstreamMessage === "string" ? `SasPay : ${upstreamMessage}` : "SasPay ne permet pas encore de vérifier cette session.",
        verificationResponse.status === 401 ? 502 : 503,
      );
    }

    const statusValue = sessionData?.status ?? verified?.status ?? verificationBody?.status;
    const status = typeof statusValue === "string" ? statusValue.toUpperCase() : "";
    const currencyValue = sessionData?.currency ?? verified?.currency ?? verificationBody?.currency;
    const currency = typeof currencyValue === "string" ? currencyValue.toUpperCase() : "";
    const amountValue = sessionData?.amount ?? verified?.amount ?? verificationBody?.amount;
    const amount = amountValue === undefined || amountValue === null ? null : String(amountValue);
    const expectedAmount = `${purchase.amount_xof}.00`;

    if (status === "SUCCESS") {
      if (currency && currency !== "XOF") return fail("La devise confirmée par SasPay ne correspond pas à XOF.", 409);
      if (amount !== null && Number(amount) !== Number(expectedAmount)) {
        return fail("Le montant confirmé par SasPay ne correspond pas au montant de la commande.", 409);
      }

      const { data: updated, error: updateError } = await admin
        .from("purchases")
        .update({ status: "paid", paid_at: new Date().toISOString() })
        .eq("id", purchase.id)
        .eq("user_id", authData.user.id)
        .eq("status", "pending")
        .select("id")
        .maybeSingle();

      if (updateError) return fail("Le paiement est confirmé, mais l'enregistrement de la commande a échoué. Contactez le support.", 500);

      await admin.from("payment_events").upsert({
        purchase_id: purchase.id,
        provider_event_id: `checkout-session:${purchase.provider_reference}:SUCCESS`,
        event_type: "checkout_session.verified",
        payload: verificationBody ?? {},
      }, { onConflict: "provider_event_id", ignoreDuplicates: true });

      return NextResponse.json({ status: "SUCCESS", paid: true, updated: Boolean(updated) }, { headers: { "Cache-Control": "no-store" } });
    }

    if (status === "FAILED") {
      await admin.from("purchases")
        .update({ status: "failed" })
        .eq("id", purchase.id)
        .eq("user_id", authData.user.id)
        .eq("status", "pending");
      return NextResponse.json({ status: "FAILED", paid: false }, { headers: { "Cache-Control": "no-store" } });
    }

    if (status === "PENDING") {
      return NextResponse.json({ status: "PENDING", paid: false }, { headers: { "Cache-Control": "no-store" } });
    }

    return fail("SasPay a renvoyé un statut de session non reconnu. Aucun fichier n'a été débloqué.", 502);
  } catch (error) {
    console.error("SasPay session verification failed:", error instanceof Error ? error.message : "unknown");
    return fail("Impossible de vérifier le paiement pour le moment.", 500);
  }
}
