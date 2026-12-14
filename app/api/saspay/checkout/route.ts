import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { createSupabaseAdmin } from "@/lib/supabase/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function jsonError(message: string, status: number) {
  return NextResponse.json({ error: message }, { status });
}

export async function POST(request: Request) {
  try {
    const apiKey = process.env.SASPAY_API_KEY;
    const appUrl = process.env.APP_URL;
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (!apiKey || !appUrl || !supabaseUrl || !anonKey || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
      return jsonError("Le paiement n'est pas encore configuré sur le serveur.", 503);
    }

    const authorization = request.headers.get("authorization") || "";
    const token = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
    if (!token) return jsonError("Connectez-vous pour effectuer cet achat.", 401);

    const authClient = createClient(supabaseUrl, anonKey, {
      auth: { autoRefreshToken: false, persistSession: false },
      global: { headers: { Authorization: `Bearer ${token}` } },
    });
    const { data: authData, error: authError } = await authClient.auth.getUser(token);
    if (authError || !authData.user) return jsonError("Session invalide. Reconnectez-vous.", 401);

    const body = await request.json().catch(() => null);
    const productId = typeof body?.productId === "string" ? body.productId : "";
    if (!productId) return jsonError("Concept introuvable.", 400);

    const admin = createSupabaseAdmin();
    const { data: product, error: productError } = await admin
      .from("products")
      .select("id,title,price_xof,status")
      .eq("id", productId)
      .eq("status", "published")
      .single();
    if (productError || !product) return jsonError("Ce concept n'est plus disponible.", 404);

    const priceXof = String(product.price_xof);
    if (!/^[1-9]\d*$/.test(priceXof) || !Number.isSafeInteger(Number(priceXof))) {
      return jsonError("Le prix de ce concept est invalide.", 400);
    }

    // A buyer can only have one purchase row per product. Reuse an existing
    // pending/failed row on retries instead of attempting a duplicate INSERT.
    const { data: existingPurchase, error: existingPurchaseError } = await admin
      .from("purchases")
      .select("id,status,provider_reference")
      .eq("user_id", authData.user.id)
      .eq("product_id", product.id)
      .maybeSingle();

    if (existingPurchaseError) {
      console.error("SasPay existing purchase lookup failed:", existingPurchaseError.message);
      return jsonError("Impossible de vérifier votre commande. Réessayez.", 500);
    }

    if (existingPurchase?.status === "paid") {
      return jsonError("Vous avez déjà acheté ce concept. Retrouvez vos deux PDF dans Mes achats.", 409);
    }

    // Never overwrite an existing SasPay session: the buyer may already have
    // completed payment even if the browser did not return to Projevia.
    if (existingPurchase?.status === "pending" && existingPurchase.provider_reference) {
      const previousSessionResponse = await fetch(
        `https://api.saspay.me/api/v1/checkout-sessions/${encodeURIComponent(existingPurchase.provider_reference)}/status/`,
        { method: "GET", headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" }, cache: "no-store" },
      );
      const previousBody = await previousSessionResponse.json().catch(() => null);
      const previousEnvelope = previousBody?.data ?? previousBody;
      const previousSession = previousEnvelope?.checkout_session ?? previousEnvelope?.session ?? previousEnvelope?.payment ?? previousEnvelope;

      if (!previousSessionResponse.ok) {
        const upstreamMessage = previousBody?.error?.message;
        return jsonError(
          typeof upstreamMessage === "string"
            ? `Impossible de vérifier votre paiement précédent auprès de SasPay : ${upstreamMessage}`
            : "Votre paiement précédent doit être vérifié avant toute nouvelle tentative. Aucun nouveau paiement n'a été lancé.",
          503,
        );
      }

      const previousStatusValue = previousSession?.status ?? previousEnvelope?.status ?? previousBody?.status;
      const previousStatus = typeof previousStatusValue === "string" ? previousStatusValue.toUpperCase() : "";
      if (previousStatus === "PENDING") {
        return jsonError("Un paiement précédent est toujours en cours. Aucun nouveau paiement n'a été lancé. Consultez Mes achats.", 409);
      }
      if (previousStatus === "SUCCESS") {
        const previousCurrency = previousSession?.currency ?? previousEnvelope?.currency ?? previousBody?.currency;
        const previousAmount = previousSession?.amount ?? previousEnvelope?.amount ?? previousBody?.amount;
        if ((typeof previousCurrency === "string" && previousCurrency.toUpperCase() !== "XOF") ||
            (previousAmount != null && Number(previousAmount) !== Number(product.price_xof))) {
          return jsonError("SasPay confirme une transaction, mais son montant ou sa devise ne correspond pas à cette commande. Contactez le support avant toute nouvelle tentative.", 409);
        }
        const { error: paidUpdateError } = await admin.from("purchases")
          .update({ status: "paid", paid_at: new Date().toISOString() })
          .eq("id", existingPurchase.id)
          .eq("status", "pending");
        if (paidUpdateError) {
          console.error("SasPay previous successful purchase update failed:", paidUpdateError.message);
          return jsonError("SasPay confirme le paiement, mais Projevia n'a pas pu actualiser votre commande. Contactez le support.", 500);
        }
        await admin.from("payment_events").upsert({
          purchase_id: existingPurchase.id,
          provider_event_id: `checkout-session:${existingPurchase.provider_reference}:SUCCESS`,
          event_type: "checkout_session.verified",
          payload: previousBody ?? {},
        }, { onConflict: "provider_event_id", ignoreDuplicates: true });
        return jsonError("Votre paiement est déjà confirmé. Retrouvez vos deux PDF dans Mes achats.", 409);
      }
      if (previousStatus !== "FAILED") {
        return jsonError("Le statut de votre paiement précédent n'est pas reconnu. Aucun nouveau paiement n'a été lancé afin d'éviter un double débit.", 502);
      }
    }

    let purchaseId = existingPurchase?.id as string | undefined;
    if (purchaseId) {
      const { error: resetError } = await admin
        .from("purchases")
        .update({
          amount_xof: Number(priceXof),
          status: "pending",
          provider: "saspay",
          provider_reference: null,
          paid_at: null,
        })
        .eq("id", purchaseId)
        .eq("user_id", authData.user.id)
        .neq("status", "paid");
      if (resetError) {
        console.error("SasPay pending purchase reset failed:", resetError.message);
        return jsonError("Impossible de reprendre votre commande. Réessayez.", 500);
      }
    } else {
      const { data: purchase, error: purchaseError } = await admin
        .from("purchases")
        .insert({
          user_id: authData.user.id,
          product_id: product.id,
          amount_xof: Number(priceXof),
          status: "pending",
          provider: "saspay",
        })
        .select("id")
        .single();

      if (purchaseError || !purchase) {
        console.error("SasPay purchase insert failed:", purchaseError?.message || "no row returned");
        return jsonError("Impossible de préparer votre commande. Réessayez.", 500);
      }
      purchaseId = purchase.id;
    }

    const purchase = { id: purchaseId! };

    const fullName =
      typeof authData.user.user_metadata?.full_name === "string"
        ? authData.user.user_metadata.full_name
        : authData.user.email || "Client Projevia";
    const checkoutResponse = await fetch("https://api.saspay.me/api/v1/checkout-sessions/", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        amount: `${priceXof}.00`,
        currency: "XOF",
        country: "BJ",
        description: `PROJEVIA — ${product.title}`,
        customer_email: authData.user.email,
        customer_name: fullName,
        return_url: `${appUrl.replace(/\/$/, "")}/espace?tab=achats&payment=return&purchase_id=${encodeURIComponent(purchase.id)}`,
        metadata: {
          purchase_id: purchase.id,
          user_id: authData.user.id,
          product_id: product.id,
          product_title: product.title,
        },
      }),
      cache: "no-store",
    });

    const responseBody = await checkoutResponse.json().catch(() => null);
    const checkout = responseBody?.data ?? responseBody;
    const checkoutId = typeof checkout?.id === "string" ? checkout.id : "";
    const checkoutUrl = typeof checkout?.checkout_url === "string" ? checkout.checkout_url : "";
    if (!checkoutResponse.ok || !checkoutId || !checkoutUrl) {
      await admin.from("purchases").update({ status: "failed" }).eq("id", purchase.id);
      return jsonError(
        responseBody?.error?.message || "SasPay n'a pas pu créer la page de paiement.",
        502,
      );
    }

    const { error: updateError } = await admin
      .from("purchases")
      .update({ provider_reference: checkoutId })
      .eq("id", purchase.id);
    if (updateError) {
      return jsonError("La session a été créée mais la commande n'a pas pu être enregistrée. Contactez le support avant de réessayer.", 500);
    }

    return NextResponse.json({ checkoutUrl });
  } catch (error) {
    console.error("SasPay checkout initialization failed:", error instanceof Error ? error.message : "unknown");
    return jsonError("Impossible d'initialiser le paiement pour le moment.", 500);
  }
}
