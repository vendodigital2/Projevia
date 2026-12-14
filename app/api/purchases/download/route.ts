import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { createSupabaseAdmin } from "@/lib/supabase/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (!supabaseUrl || !anonKey || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
      return NextResponse.json({ error: "Téléchargement momentanément indisponible." }, { status: 503 });
    }

    const authorization = request.headers.get("authorization") || "";
    const token = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
    if (!token) return NextResponse.json({ error: "Connectez-vous pour télécharger vos fichiers." }, { status: 401 });

    const authClient = createClient(supabaseUrl, anonKey, { auth: { autoRefreshToken: false, persistSession: false } });
    const { data: authData, error: authError } = await authClient.auth.getUser(token);
    if (authError || !authData.user) return NextResponse.json({ error: "Session invalide." }, { status: 401 });

    const url = new URL(request.url);
    const purchaseId = url.searchParams.get("purchaseId") || "";
    const fileNumber = url.searchParams.get("file") || "";
    if (!purchaseId || (fileNumber !== "1" && fileNumber !== "2")) {
      return NextResponse.json({ error: "Référence de téléchargement invalide." }, { status: 400 });
    }

    const admin = createSupabaseAdmin();
    const { data: purchase, error: purchaseError } = await admin
      .from("purchases")
      .select("id,status,user_id,products(pdf_path,pdf_path_2,title)")
      .eq("id", purchaseId)
      .eq("user_id", authData.user.id)
      .eq("status", "paid")
      .single();

    if (purchaseError || !purchase) {
      return NextResponse.json({ error: "Ce téléchargement est réservé à un achat payé sur votre compte." }, { status: 403 });
    }

    const product = Array.isArray(purchase.products) ? purchase.products[0] : purchase.products;
    const path = fileNumber === "1" ? product?.pdf_path : product?.pdf_path_2;
    if (typeof path !== "string" || !path) {
      return NextResponse.json({ error: "Ce fichier n'est pas encore disponible. Contactez le support." }, { status: 404 });
    }

    const { data, error } = await admin.storage.from("product-assets").createSignedUrl(path, 60, { download: true });
    if (error || !data?.signedUrl) {
      console.error("Projevia signed download URL failed:", error?.message || "missing URL");
      return NextResponse.json({ error: "Impossible de préparer le téléchargement." }, { status: 500 });
    }

    return NextResponse.json({ url: data.signedUrl }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Projevia download authorization failed:", error instanceof Error ? error.message : "unknown");
    return NextResponse.json({ error: "Impossible de préparer le téléchargement." }, { status: 500 });
  }
}
