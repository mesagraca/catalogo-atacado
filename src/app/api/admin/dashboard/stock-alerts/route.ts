import { NextResponse } from "next/server";
import { hasAdminAccess } from "@/lib/admin-access";
import { runAndSendStockAlertEmail } from "@/lib/stock-alert-email";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

/**
 * Endpoint de cron diário (08:00 BRT / 11:00 UTC) para alerta automático de estoque crítico e saldo de anúncios.
 *
 * @description
 * Aceita chamadas autenticadas pelo Vercel Cron (`x-vercel-cron` / `CRON_SECRET`) ou sessão administrativa.
 * Só dispara o e-mail se houver produtos esgotados/acabando ou saldo baixo em Ads (anti-spam).
 *
 * @param {Request} request - Requisição HTTP do cron ou admin
 * @returns {Promise<NextResponse>} Status e contagens do alerta (sem PII)
 * @category Admin/Alerts
 * @since v4.4.0
 */
export async function GET(request: Request) {
  const authHeader = request.headers.get("authorization") || "";
  const cronSecret = process.env.CRON_SECRET || "";
  const isVercelCronHeader = request.headers.get("x-vercel-cron") === "1";
  const isValidCronSecret = Boolean(cronSecret && authHeader === `Bearer ${cronSecret}`);
  const isAdmin = await hasAdminAccess();

  if (!isVercelCronHeader && !isValidCronSecret && !isAdmin) {
    return NextResponse.json({ message: "Não autorizado." }, { status: 401 });
  }

  try {
    const result = await runAndSendStockAlertEmail({ forceSendIfEmpty: false });
    return NextResponse.json(result, { status: result.ok ? 200 : 500 });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return NextResponse.json(
      { ok: false, sent: false, error: msg },
      { status: 500 },
    );
  }
}

/**
 * Endpoint para disparo manual sob demanda a partir do card "Alerta de Estoque Crítico" no Dashboard.
 *
 * @returns {Promise<NextResponse>} Resultado do envio via Resend
 * @category Admin/Alerts
 * @since v4.4.0
 */
export async function POST() {
  const isAdmin = await hasAdminAccess();
  if (!isAdmin) {
    return NextResponse.json({ message: "Não autorizado." }, { status: 401 });
  }

  try {
    const result = await runAndSendStockAlertEmail({ forceSendIfEmpty: true });
    return NextResponse.json(result, { status: result.ok ? 200 : 500 });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return NextResponse.json(
      { ok: false, sent: false, error: msg },
      { status: 500 },
    );
  }
}
