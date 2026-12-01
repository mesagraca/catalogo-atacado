import { NextResponse } from "next/server";
import { getValidTraySession, getTraySession, isTokenExpiringSoon } from "@/lib/tray-client";
import { syncRecentTrayOrdersToSupabase } from "@/lib/tray-orders-sync";

export const maxDuration = 60;

/**
 * Endpoint de monitoramento, renovação preventiva e backup incremental diário da Tray Commerce.
 *
 * @description
 * 1. Verifica o status do token de acesso e do refresh token.
 * 2. Se o token estiver a menos de 30 minutos de expirar, renova preventivamente via Mutex.
 * 3. Sincroniza pedidos recentes (janela de 90 dias) para `tray_orders_history` no Supabase,
 *    preservando o histórico permanente mesmo após a expiração da janela de listagem da Tray.
 * 4. Retorna diagnóstico completo de conectividade e contagem de pedidos sincronizados.
 *
 * @returns {Promise<NextResponse>} Resumo do estado da sessão e da sincronização de pedidos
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

    return NextResponse.json({
      ok: true,
      message: wasExpiringSoon
        ? "Token da Tray Commerce renovado preventivamente e pedidos sincronizados."
        : "Sessão da Tray Commerce saudável e histórico de pedidos sincronizado.",
      was_renewed: wasExpiringSoon,
      orders_synced: syncResult.syncedCount,
      orders_checked: syncResult.totalRecentChecked,
      orders_sync_warning: syncResult.warning,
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
