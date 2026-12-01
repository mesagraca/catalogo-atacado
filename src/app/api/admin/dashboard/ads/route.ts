import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { hasAdminAccess } from "@/lib/admin-access";
import type { AdPlatform } from "@/types/dashboard";

export const dynamic = "force-dynamic";

/**
 * Consulta registros de investimento em anúncios publicitários.
 *
 * @description
 * Retorna os lançamentos da tabela marketing_ad_spend ordenados por data decrescente.
 *
 * @returns {Promise<NextResponse>} Lista de registros de anúncios
 * @category Admin
 * @since v3.0.0
 */
export async function GET(request: Request) {
  const isAuthorized = await hasAdminAccess();
  if (!isAuthorized) {
    return NextResponse.json({ message: "Não autorizado." }, { status: 401 });
  }

  if (!supabaseAdmin) {
    return NextResponse.json({ message: "Banco de dados indisponível." }, { status: 500 });
  }

  const { searchParams } = new URL(request.url);
  const platform = searchParams.get("platform");
  const startDate = searchParams.get("start_date");

  let query = supabaseAdmin
    .from("marketing_ad_spend")
    .select("*")
    .order("date", { ascending: false });

  if (platform && platform !== "all") {
    query = query.eq("platform", platform);
  }

  if (startDate) {
    query = query.gte("date", startDate);
  }

  const { data, error } = await query;
  if (error) {
    return NextResponse.json({ message: error.message }, { status: 500 });
  }

  return NextResponse.json({ records: data || [] });
}

/**
 * Cadastra novo registro de investimento em anúncio publicitário.
 *
 * @description
 * Valida o payload e persiste na tabela marketing_ad_spend no Supabase.
 *
 * @param {Request} request - Requisição contendo o payload em JSON
 * @returns {Promise<NextResponse>} Registro cadastrado ou mensagem de erro
 * @category Admin
 * @since v3.0.0
 */
export async function POST(request: Request) {
  const isAuthorized = await hasAdminAccess();
  if (!isAuthorized) {
    return NextResponse.json({ message: "Não autorizado." }, { status: 401 });
  }

  if (!supabaseAdmin) {
    return NextResponse.json({ message: "Banco de dados indisponível." }, { status: 500 });
  }

  try {
    const body = (await request.json()) as {
      platform: AdPlatform;
      date: string;
      amount_spent: number;
      impressions?: number;
      clicks?: number;
      conversions?: number;
      campaign_name?: string;
      notes?: string;
    };

    if (!body.platform || !body.date || body.amount_spent == null) {
      return NextResponse.json(
        { message: "Campos obrigatórios ausentes: platform, date, amount_spent." },
        { status: 400 },
      );
    }

    const payload = {
      platform: body.platform,
      date: body.date,
      amount_spent: Number(body.amount_spent),
      impressions: Number(body.impressions || 0),
      clicks: Number(body.clicks || 0),
      conversions: Number(body.conversions || 0),
      campaign_name: body.campaign_name || "",
      notes: body.notes || "",
      updated_at: new Date().toISOString(),
    };

    const { data, error } = await supabaseAdmin
      .from("marketing_ad_spend")
      .insert(payload)
      .select()
      .single();

    if (error) {
      return NextResponse.json({ message: error.message }, { status: 500 });
    }

    return NextResponse.json({ record: data }, { status: 201 });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Erro interno ao salvar anúncio.";
    return NextResponse.json({ message: msg }, { status: 500 });
  }
}
