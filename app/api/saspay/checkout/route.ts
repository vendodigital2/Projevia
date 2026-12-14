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
    if (!/^[1-9]\\d*$/.test(priceXof) || !Number.isSafeInteger(Number(priceXof))) {
      return jsonError("Le prix de ce concept est invalide.", 400);
    }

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
      return jsonError("Impossible de préparer votre commande. Réessayez.", 500);
    }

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
        return_url: `${appUrl.replace(/\/$/, "")}/espace?tab=achats&payment=return`,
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
        checkoutResponse.status >= 400 && checkoutResponse.status < 600 ? 502 : 502,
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
