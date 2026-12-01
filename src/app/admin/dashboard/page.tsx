import { DashboardClient } from "@/components/dashboard/dashboard-client";
import { AdminAccess } from "@/components/admin-access";
import { hasAdminAccess } from "@/lib/admin-access";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Dashboard Financeira & Vendas | Mesa & Graça",
  description: "Métricas consolidadas de vendas, custos, lucratividade por canal e investimento em anúncios.",
  robots: { index: false, follow: false },
};

/**
 * Página de Dashboard Financeira do Catálogo Administrativo.
 *
 * @description
 * Valida o acesso administrativo (cookie seguro ou token de sessão).
 * Se autorizado, renderiza a interface interativa DashboardClient.
 *
 * @returns {Promise<JSX.Element>} Interface de métricas ou barreira de acesso
 * @category Admin
 * @since v3.0.0
 */
export default async function AdminDashboardPage() {
  const isAuthorized = await hasAdminAccess();
  return isAuthorized ? <DashboardClient /> : <AdminAccess />;
}
