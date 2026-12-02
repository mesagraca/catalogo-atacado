import { NextResponse } from "next/server";
import { getValidTraySession, getTraySession, isTokenExpiringSoon } from "@/lib/tray-client";
import { syncRecentTrayOrdersToSupabase } from "@/lib/tray-orders-sync";
import { syncShopeeAds } from "@/lib/shopee-ads-sync";
import { syncMetaAds } from "@/lib/meta-ads-sync";

export const maxDuration = 60;

/**
 * Endpoint de monitoramento, renovação preventiva e backup incremental diário da Tray Commerce e Ads.
 *
 * @description
 * 1. Verifica o status do token de acesso e do refresh token da Tray.
 * 2. Se o token estiver a menos de 30 minutos de expirar, renova preventivamente via Mutex.
 * 3. Sincroniza pedidos recentes (janela de 90 dias) para `tray_orders_history` no Supabase.
 * 4. Renova preventivamente o token da Shopee e sincroniza os últimos 7 dias de Shopee Ads e Meta Ads.
 *
 * @returns {Promise<NextResponse>} Resumo do estado das sessões e sincronizações
 * @category Integrations
 * @since v3.4.0
 */
export async function GET() {
  try {
    const initialSession = await getTraySession(true);
    if (!initialSession) {
      return NextResponse.json(
        { ok: false, message: "Nenhuma sessão da Tray Commerce configurada." },
        { status: 404 },
      );
    }

    const wasExpiringSoon = isTokenExpiringSoon(initialSession, 30);
    const validSession = await getValidTraySession();
    const syncResult = await syncRecentTrayOrdersToSupabase({ force: true });

    // Sincronização diária automática de Shopee Ads (renova sessão Shopee) e Meta Ads (últimos 7 dias)
    const nowBr = new Date(Date.now() - 3 * 60 * 60 * 1000);
    const endIso = nowBr.toISOString().split("T")[0];
    const startIso = new Date(nowBr.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString().split("T")[0];

    const [shopeeAdsSync, metaAdsSync] = await Promise.allSettled([
      syncShopeeAds(startIso, endIso),
      syncMetaAds(startIso, endIso),
    ]);

    return NextResponse.json({
      ok: true,
      message: wasExpiringSoon
        ? "Token da Tray Commerce renovado preventivamente, pedidos e Ads sincronizados."
        : "Sessão da Tray Commerce saudável; pedidos e Ads sincronizados.",
      was_renewed: wasExpiringSoon,
      orders_synced: syncResult.syncedCount,
      orders_checked: syncResult.totalRecentChecked,
      orders_sync_warning: syncResult.warning,
      shopee_ads_sync:
        shopeeAdsSync.status === "fulfilled"
          ? { success: shopeeAdsSync.value.success, records: shopeeAdsSync.value.records_imported }
          : { success: false, error: String(shopeeAdsSync.reason) },
      meta_ads_sync:
        metaAdsSync.status === "fulfilled"
          ? { success: metaAdsSync.value.success, records: metaAdsSync.value.records_imported }
          : { success: false, error: String(metaAdsSync.reason) },
      api_base: validSession.api_base,
      date_expiration_access_token: validSession.date_expiration_access_token,
      date_expiration_refresh_token: validSession.date_expiration_refresh_token,
      updated_at: validSession.updated_at,
    });
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    return NextResponse.json(
      { ok: false, error: errorMsg, message: "Falha na verificação de integridade da Tray." },
      { status: 500 },
    );
  }
}
