/**
 * Serviço de Monitoramento e Envio de Alertas por E-mail (Estoque Crítico + Saldo de Anúncios).
 *
 * @description
 * 1. Consulta os produtos ativos e visíveis na Loja Virtual diretamente na API da Tray Commerce
 *    (`available = 1` e `available_in_store = 1`, excluindo automaticamente SKUs internos `VIP-`).
 * 2. Cruza com o histórico de vendas dos últimos 30 dias no Supabase (`tray_orders_history`)
 *    para priorizar a reposição pelos campeões de venda.
 * 3. Separa os itens em duas categorias:
 *    - Esgotados (`stock <= 0`)
 *    - Acabando (`1 <= stock <= 5`)
 * 4. Verifica saldo restante de Shopee Ads e Meta Ads (`< R$ 120` ou `<= 3 dias` estimados).
 * 5. Envia resumo HTML responsivo via API REST do Resend (zero dependências extras).
 *
 * @category Admin/Alerts
 * @since v4.4.0
 */

import { supabaseAdmin } from "@/lib/supabase";
import { trayApiFetch } from "@/lib/tray-client";
import { isOwnProductionTextile } from "@/lib/sheet-costs";
import { getShopeeAdsBalance } from "@/lib/shopee-ads-sync";
import { getMetaAdsBalance } from "@/lib/meta-ads-sync";

export interface StockAlertProductItem {
  id: string;
  sku: string;
  name: string;
  stock: number;
  price: number;
  image_url: string | null;
  units_sold_30d: number;
  is_kit: boolean;
}

export interface AdBalanceAlertItem {
  platform: "shopee_ads" | "meta_ads";
  label: string;
  balance: number;
  estimated_days_left: number | null;
  severity: "critical" | "low";
}

export interface StockAlertSnapshot {
  generated_at: string;
  out_of_stock: StockAlertProductItem[];
  low_stock: StockAlertProductItem[];
  low_ad_balances: AdBalanceAlertItem[];
  total_active_checked: number;
}

export interface SendStockAlertResult {
  ok: boolean;
  sent: boolean;
  skipped_reason?: string;
  email_id?: string;
  recipients_count: number;
  snapshot: {
    out_of_stock_count: number;
    low_stock_count: number;
    low_ad_balances_count: number;
    total_active_checked: number;
  };
  error?: string;
}

const LOW_STOCK_THRESHOLD = 5;
const AD_BALANCE_LOW_THRESHOLD = 120;
const AD_BALANCE_CRITICAL_THRESHOLD = 50;
const TRAY_PRODUCTS_LIST_URL =
  "https://www.mesaegraca.com.br/admin/products/list?sort=-id&page%5Bsize%5D=200&page%5Bnumber%5D=1";

interface TrayProductListResponse {
  Products?: Array<{
    Product: {
      id: string;
      name: string;
      reference?: string;
      price?: string;
      stock?: string;
      available?: string;
      available_in_store?: string;
      is_kit?: string;
      ProductImage?: Array<{
        https?: string;
        http?: string;
        thumbs?: {
          "180"?: { https?: string; http?: string };
          "90"?: { https?: string; http?: string };
        };
      }>;
    };
  }>;
}

function escapeHtml(raw: string): string {
  return String(raw || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatBrl(v: number): string {
  return new Intl.NumberFormat("pt-BR", {
    style: "currency",
    currency: "BRL",
  }).format(v);
}

/**
 * Coleta os produtos ativos em estoque crítico/esgotado na Tray e saldos baixos de anúncios.
 *
 * @returns {Promise<StockAlertSnapshot>} Snapshot consolidado pronto para exibição ou envio por e-mail
 * @category Admin/Alerts
 * @since v4.4.0
 */
export async function collectStockAndAdsAlerts(): Promise<StockAlertSnapshot> {
  // 1. Buscar todos os produtos da Tray (paginado)
  const allTrayProducts: NonNullable<TrayProductListResponse["Products"]>[number]["Product"][] = [];
  for (let page = 1; page <= 12; page++) {
    const res = await trayApiFetch<TrayProductListResponse>(`products?limit=50&page=${page}`);
    const list = res?.Products || [];
    if (list.length === 0) break;
    for (const item of list) {
      if (item?.Product) allTrayProducts.push(item.Product);
    }
    if (list.length < 50) break;
  }

  // 2. Carregar vendas dos últimos 30 dias do Supabase para ordenar por giro
  const salesByProductId = new Map<string, number>();
  const salesBySku = new Map<string, number>();

  if (supabaseAdmin) {
    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString().split("T")[0];
    const { data: recentOrders } = await supabaseAdmin
      .from("tray_orders_history")
      .select("status, products_sold")
      .gte("order_date", thirtyDaysAgo)
      .limit(1000);

    for (const row of recentOrders || []) {
      const statusUp = String(row.status || "").toUpperCase();
      if (statusUp.includes("CANCELADO")) continue;
      const items = Array.isArray(row.products_sold) ? row.products_sold : [];
      for (const item of items) {
        const p = (item as { ProductsSold?: { product_id?: string; reference?: string; quantity?: string } })?.ProductsSold;
        if (!p) continue;
        const qty = Number(p.quantity || 1);
        const pid = String(p.product_id || "");
        const sku = String(p.reference || "").toUpperCase().trim();
        if (pid) salesByProductId.set(pid, (salesByProductId.get(pid) || 0) + qty);
        if (sku) salesBySku.set(sku, (salesBySku.get(sku) || 0) + qty);
      }
    }
  }

  // 3. Filtrar apenas produtos ATIVOS, VISÍVEIS na Loja Virtual e de CONFECÇÃO PRÓPRIA (excluindo terceiros e SKUs VIP-)
  const activeStoreProducts = allTrayProducts.filter((p) => {
    if (String(p.available) !== "1") return false;
    if (String(p.available_in_store) === "0") return false;
    const skuUp = String(p.reference || "").toUpperCase().trim();
    if (skuUp.startsWith("VIP-")) return false;
    if (String(p.name || "").toUpperCase().startsWith("[VIP")) return false;
    return isOwnProductionTextile(p.name, p.reference);
  });

  const outOfStock: StockAlertProductItem[] = [];
  const lowStock: StockAlertProductItem[] = [];

  for (const p of activeStoreProducts) {
    const stock = Number(p.stock ?? 0);
    if (!Number.isFinite(stock) || stock > LOW_STOCK_THRESHOLD) continue;

    const skuUp = String(p.reference || "").toUpperCase().trim();
    const sold30d = Math.max(salesByProductId.get(String(p.id)) || 0, skuUp ? salesBySku.get(skuUp) || 0 : 0);
    const firstImg = p.ProductImage?.[0];
    const imgUrl =
      firstImg?.thumbs?.["180"]?.https ||
      firstImg?.thumbs?.["90"]?.https ||
      firstImg?.https ||
      firstImg?.http ||
      null;

    const entry: StockAlertProductItem = {
      id: String(p.id),
      sku: p.reference || `#${p.id}`,
      name: String(p.name || "").trim(),
      stock,
      price: Number(p.price || 0),
      image_url: imgUrl,
      units_sold_30d: sold30d,
      is_kit: String(p.is_kit) === "1",
    };

    if (stock <= 0) {
      outOfStock.push(entry);
    } else {
      lowStock.push(entry);
    }
  }

  // Ordenar: mais vendidos primeiro, depois menor estoque e ordem alfabética
  outOfStock.sort((a, b) => b.units_sold_30d - a.units_sold_30d || a.name.localeCompare(b.name));
  lowStock.sort(
    (a, b) => b.units_sold_30d - a.units_sold_30d || a.stock - b.stock || a.name.localeCompare(b.name),
  );

  // 4. Verificar saldos baixos de anúncios (Shopee Ads e Meta Ads)
  const lowAdBalances: AdBalanceAlertItem[] = [];
  const [shopeeBalRes, metaBalRes] = await Promise.allSettled([
    getShopeeAdsBalance(true),
    getMetaAdsBalance(true),
  ]);

  const avgDailyByPlatform: Record<string, number> = {};
  if (supabaseAdmin) {
    const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString().split("T")[0];
    const { data: ads7d } = await supabaseAdmin
      .from("marketing_ad_spend")
      .select("platform, amount_spent")
      .gte("date", sevenDaysAgo);

    const acc: Record<string, { sum: number; days: number }> = {};
    for (const r of ads7d || []) {
      const sp = Number(r.amount_spent || 0);
      if (sp <= 0) continue;
      const key = String(r.platform);
      if (!acc[key]) acc[key] = { sum: 0, days: 0 };
      acc[key].sum += sp;
      acc[key].days += 1;
    }
    for (const [k, v] of Object.entries(acc)) {
      if (v.days > 0) avgDailyByPlatform[k] = v.sum / v.days;
    }
  }

  const checkAdBalance = (
    platform: "shopee_ads" | "meta_ads",
    label: string,
    bal: number | null,
  ) => {
    if (bal == null || !Number.isFinite(bal)) return;
    const avg = avgDailyByPlatform[platform] || 0;
    const daysLeft = avg > 0 ? Math.max(0, Math.floor(bal / avg)) : null;
    const isCritical = bal < AD_BALANCE_CRITICAL_THRESHOLD || (daysLeft !== null && daysLeft <= 1);
    const isLow = bal < AD_BALANCE_LOW_THRESHOLD || (daysLeft !== null && daysLeft <= 3);
    if (isCritical || isLow) {
      lowAdBalances.push({
        platform,
        label,
        balance: bal,
        estimated_days_left: daysLeft,
        severity: isCritical ? "critical" : "low",
      });
    }
  };

  if (shopeeBalRes.status === "fulfilled" && shopeeBalRes.value.available) {
    checkAdBalance("shopee_ads", "Shopee Ads", shopeeBalRes.value.balance);
  }
  if (metaBalRes.status === "fulfilled" && metaBalRes.value.available) {
    checkAdBalance("meta_ads", "Meta Ads (Instagram & Facebook)", metaBalRes.value.balance);
  }

  return {
    generated_at: new Date().toISOString(),
    out_of_stock: outOfStock,
    low_stock: lowStock,
    low_ad_balances: lowAdBalances,
    total_active_checked: activeStoreProducts.length,
  };
}

/**
 * Monta o corpo HTML responsivo do e-mail de alerta com identidade Mesa & Graça.
 */
function buildStockAlertEmailHtml(snapshot: StockAlertSnapshot): string {
  const dateLabel = new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(snapshot.generated_at));

  const renderProductRows = (items: StockAlertProductItem[], isOut: boolean) =>
    items
      .map((item) => {
        const badgeBg = isOut ? "#fee2e2" : "#fef3c7";
        const badgeColor = isOut ? "#991b1b" : "#92400e";
        const badgeText = isOut ? `ESGOTADO (${item.stock} un)` : `Restam ${item.stock} un`;
        const trayEditUrl = `https://www.mesaegraca.com.br/admin/products/${encodeURIComponent(item.id)}/edit`;
        const salesText =
          item.units_sold_30d > 0
            ? `<span style="color:#047857;font-weight:700;">${item.units_sold_30d} venda(s) em 30d</span>`
            : `<span style="color:#78716c;">Sem vendas em 30d</span>`;
        const imgHtml = item.image_url
          ? `<a href="${trayEditUrl}" target="_blank" style="text-decoration:none;display:block;"><img src="${escapeHtml(item.image_url)}" alt="${escapeHtml(item.name)}" width="48" height="48" style="width:48px;height:48px;object-fit:cover;border-radius:8px;border:1px solid #e7e5e4;display:block;" /></a>`
          : `<a href="${trayEditUrl}" target="_blank" style="text-decoration:none;display:block;width:48px;height:48px;border-radius:8px;background:#f5f5f4;border:1px solid #e7e5e4;text-align:center;line-height:48px;font-size:18px;">📦</a>`;

        return `
          <tr>
            <td style="padding:10px 8px;border-bottom:1px solid #f5f5f4;width:56px;vertical-align:middle;">
              ${imgHtml}
            </td>
            <td style="padding:10px 8px;border-bottom:1px solid #f5f5f4;vertical-align:middle;">
              <div style="font-size:13px;font-weight:700;line-height:1.35;">
                <a href="${trayEditUrl}" target="_blank" style="color:#1c1917;text-decoration:none;">${escapeHtml(item.name)}</a>
              </div>
              <div style="font-size:11px;color:#78716c;margin-top:3px;">
                SKU: <code style="font-family:monospace;background:#f5f5f4;padding:1px 5px;border-radius:4px;color:#44403c;">${escapeHtml(item.sku)}</code>
                &nbsp;·&nbsp; ${formatBrl(item.price)}
                &nbsp;·&nbsp; ${salesText}
              </div>
            </td>
            <td style="padding:10px 8px;border-bottom:1px solid #f5f5f4;text-align:right;vertical-align:middle;white-space:nowrap;">
              <div>
                <a href="${trayEditUrl}" target="_blank" style="display:inline-block;background:${badgeBg};color:${badgeColor};font-size:11px;font-weight:800;padding:4px 10px;border-radius:999px;text-decoration:none;">
                  ${badgeText}
                </a>
              </div>
              <div style="margin-top:4px;">
                <a href="${trayEditUrl}" target="_blank" style="font-size:10px;font-weight:700;color:#9a3412;text-decoration:none;">
                  Editar na Tray →
                </a>
              </div>
            </td>
          </tr>`;
      })
      .join("");

  const adBalanceSection =
    snapshot.low_ad_balances.length > 0
      ? `
        <table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="border-collapse:collapse;margin-bottom:24px;">
          <tr>
            <td style="background:#fff5f5;border:1px solid #fecdd3;border-left:4px solid #be123c;border-radius:10px;padding:16px 18px;">
              <div style="font-size:12px;font-weight:800;text-transform:uppercase;letter-spacing:0.6px;color:#9f1239;margin-bottom:8px;">
                💳 Saldo Baixo em Anúncios
              </div>
              ${snapshot.low_ad_balances
                .map(
                  (a) => `
                  <div style="font-size:13px;color:#4c0519;line-height:1.5;padding:2px 0;">
                    <strong>${escapeHtml(a.label)}:</strong> restam <strong style="color:#be123c;">${formatBrl(a.balance)}</strong>${
                      a.estimated_days_left !== null
                        ? ` <span style="color:#881337;">(duração estimada: ~${a.estimated_days_left} dia${a.estimated_days_left === 1 ? "" : "s"})</span>`
                        : ""
                    }
                  </div>`,
                )
                .join("")}
            </td>
          </tr>
        </table>`
      : "";

  const outOfStockSection =
    snapshot.out_of_stock.length > 0
      ? `
        <table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="border-collapse:collapse;margin-bottom:24px;">
          <tr>
            <td style="padding-bottom:10px;">
              <div style="font-size:14px;font-weight:800;color:#991b1b;">
                🚨 Esgotados — Confecção Própria (${snapshot.out_of_stock.length})
              </div>
            </td>
          </tr>
          <tr>
            <td style="border:1px solid #fecaca;border-radius:12px;overflow:hidden;background:#ffffff;">
              <table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="border-collapse:collapse;">
                <tbody>
                  ${renderProductRows(snapshot.out_of_stock, true)}
                </tbody>
              </table>
            </td>
          </tr>
        </table>`
      : "";

  const lowStockSection =
    snapshot.low_stock.length > 0
      ? `
        <table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="border-collapse:collapse;margin-bottom:24px;">
          <tr>
            <td style="padding-bottom:10px;">
              <div style="font-size:14px;font-weight:800;color:#92400e;">
                ⚠️ Acabando — 1 a ${LOW_STOCK_THRESHOLD} unidades (${snapshot.low_stock.length})
              </div>
            </td>
          </tr>
          <tr>
            <td style="border:1px solid #fde68a;border-radius:12px;overflow:hidden;background:#ffffff;">
              <table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="border-collapse:collapse;">
                <tbody>
                  ${renderProductRows(snapshot.low_stock, false)}
                </tbody>
              </table>
            </td>
          </tr>
        </table>`
      : "";

  return `
<!DOCTYPE html>
<html lang="pt-BR">
<head><meta charset="utf-8" /></head>
<body style="margin:0;padding:24px 12px;background:#f5f3ef;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1c1917;">
  <table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="max-width:640px;margin:0 auto;background:#ffffff;border:1px solid #e7e2da;border-radius:16px;overflow:hidden;border-collapse:separate;">
    <!-- Filete Superior Editorial -->
    <tr>
      <td style="height:4px;background:#451a03;font-size:0;line-height:0;">&nbsp;</td>
    </tr>

    <!-- Cabeçalho Editorial Claro Mesa & Graça -->
    <tr>
      <td style="background:#faf7f2;padding:26px 28px 22px 28px;border-bottom:1px solid #ebe5dc;">
        <table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="border-collapse:collapse;">
          <tr>
            <td style="vertical-align:middle;">
              <div style="font-family:Georgia,'Times New Roman',serif;font-size:24px;font-weight:400;color:#1c1917;letter-spacing:-0.3px;line-height:1;">
                Mesa<span style="color:#b45309;font-style:italic;">&amp;</span>Graça
              </div>
              <div style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:1.4px;color:#9a3412;margin-top:8px;">
                Confecção Própria · Alerta Diário de Reposição
              </div>
            </td>
            <td style="text-align:right;vertical-align:top;">
              <div style="font-size:11px;font-weight:600;color:#57534e;background:#ffffff;border:1px solid #e7e2da;border-radius:999px;padding:5px 12px;display:inline-block;white-space:nowrap;">
                ${dateLabel}
              </div>
            </td>
          </tr>
          <tr>
            <td colspan="2" style="padding-top:14px;">
              <div style="font-size:18px;font-weight:800;color:#1c1917;line-height:1.3;">
                Resumo de Estoque Crítico &amp; Saldo de Anúncios
              </div>
              <div style="font-size:12px;color:#78716c;margin-top:4px;line-height:1.45;">
                Auditoria em <strong>${snapshot.total_active_checked} peças ativas de confecção própria</strong> na loja virtual (excluindo cerâmicas de terceiros e itens internos VIP).
              </div>
            </td>
          </tr>
        </table>
      </td>
    </tr>

    <!-- Corpo Principal -->
    <tr>
      <td style="padding:24px 28px;">
        <!-- 3 Cards de Resumo (layout tabela 100% alinhado no Gmail) -->
        <table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="border-collapse:collapse;margin-bottom:22px;">
          <tr>
            <td width="31%" style="background:#fef2f2;border:1px solid #fecaca;border-radius:12px;padding:14px 10px;text-align:center;vertical-align:middle;">
              <div style="font-size:26px;font-weight:900;color:#991b1b;line-height:1.1;">${snapshot.out_of_stock.length}</div>
              <div style="font-size:11px;font-weight:700;color:#7f1d1d;margin-top:4px;">Esgotados</div>
            </td>
            <td width="3.5%" style="font-size:0;line-height:0;">&nbsp;</td>
            <td width="31%" style="background:#fffbeb;border:1px solid #fde68a;border-radius:12px;padding:14px 10px;text-align:center;vertical-align:middle;">
              <div style="font-size:26px;font-weight:900;color:#92400e;line-height:1.1;">${snapshot.low_stock.length}</div>
              <div style="font-size:11px;font-weight:700;color:#78350f;margin-top:4px;">Acabando (1–${LOW_STOCK_THRESHOLD} un)</div>
            </td>
            <td width="3.5%" style="font-size:0;line-height:0;">&nbsp;</td>
            <td width="31%" style="background:${snapshot.low_ad_balances.length > 0 ? "#fff1f2" : "#ecfdf5"};border:1px solid ${snapshot.low_ad_balances.length > 0 ? "#fecdd3" : "#a7f3d0"};border-radius:12px;padding:14px 10px;text-align:center;vertical-align:middle;">
              <div style="font-size:26px;font-weight:900;color:${snapshot.low_ad_balances.length > 0 ? "#be123c" : "#065f46"};line-height:1.1;">${snapshot.low_ad_balances.length}</div>
              <div style="font-size:11px;font-weight:700;color:${snapshot.low_ad_balances.length > 0 ? "#881337" : "#047857"};margin-top:4px;">Alertas de Ads</div>
            </td>
          </tr>
        </table>

        ${adBalanceSection}
        ${outOfStockSection}
        ${lowStockSection}

        <!-- CTA -->
        <table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="border-collapse:collapse;margin-top:8px;">
          <tr>
            <td style="text-align:center;padding-top:6px;">
              <a href="${TRAY_PRODUCTS_LIST_URL}" target="_blank" style="display:inline-block;background:#451a03;color:#ffffff;text-decoration:none;font-size:13px;font-weight:700;padding:12px 26px;border-radius:10px;">
                Gerenciar Produtos na Tray →
              </a>
              <div style="margin-top:10px;">
                <a href="https://catalogo.mesaegraca.com.br/admin/dashboard" target="_blank" style="font-size:11px;font-weight:600;color:#78716c;text-decoration:underline;">
                  ou abrir Painel de Vendas &amp; Lucro
                </a>
              </div>
            </td>
          </tr>
        </table>
      </td>
    </tr>

    <!-- Rodapé -->
    <tr>
      <td style="background:#faf7f2;border-top:1px solid #ebe5dc;padding:14px 28px;font-size:11px;color:#78716c;text-align:center;">
        Enviado automaticamente pelo Painel Mesa &amp; Graça · Foco exclusivo em peças de confecção própria.
      </td>
    </tr>
  </table>
</body>
</html>`;
}

/**
 * Executa a coleta e envia o alerta por e-mail via Resend API caso existam itens críticos.
 *
 * @param {object} [options] - Opções de envio
 * @param {boolean} [options.forceSendIfEmpty=false] - Envia mesmo sem itens em alerta (ex: teste manual)
 * @returns {Promise<SendStockAlertResult>} Resultado do envio com contagens auditadas (sem PII)
 * @category Admin/Alerts
 * @since v4.4.0
 */
export async function runAndSendStockAlertEmail(options?: {
  forceSendIfEmpty?: boolean;
}): Promise<SendStockAlertResult> {
  const apiKey = process.env.RESEND_API_KEY;
  const fromEmail = process.env.STOCK_ALERT_FROM_EMAIL || "Mesa & Graça Alertas <alertas@montuan.com.br>";
  const rawRecipients = process.env.STOCK_ALERT_TO_EMAILS || "";
  const recipients = rawRecipients
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.includes("@"));

  const snapshot = await collectStockAndAdsAlerts();
  const summaryCounts = {
    out_of_stock_count: snapshot.out_of_stock.length,
    low_stock_count: snapshot.low_stock.length,
    low_ad_balances_count: snapshot.low_ad_balances.length,
    total_active_checked: snapshot.total_active_checked,
  };

  if (!apiKey || recipients.length === 0) {
    return {
      ok: false,
      sent: false,
      recipients_count: recipients.length,
      snapshot: summaryCounts,
      error: "Variáveis RESEND_API_KEY ou STOCK_ALERT_TO_EMAILS não configuradas.",
    };
  }

  const hasAlerts =
    snapshot.out_of_stock.length > 0 ||
    snapshot.low_stock.length > 0 ||
    snapshot.low_ad_balances.length > 0;

  if (!hasAlerts && !options?.forceSendIfEmpty) {
    return {
      ok: true,
      sent: false,
      skipped_reason: "Nenhum produto esgotado/acabando ou saldo baixo de anúncios encontrado.",
      recipients_count: recipients.length,
      snapshot: summaryCounts,
    };
  }

  const subjectParts: string[] = [];
  if (snapshot.out_of_stock.length > 0) subjectParts.push(`${snapshot.out_of_stock.length} esgotado(s)`);
  if (snapshot.low_stock.length > 0) subjectParts.push(`${snapshot.low_stock.length} acabando`);
  if (snapshot.low_ad_balances.length > 0) subjectParts.push("saldo baixo em Ads");

  const subject =
    subjectParts.length > 0
      ? `⚠️ Mesa & Graça: ${subjectParts.join(" · ")}`
      : "✅ Mesa & Graça: Estoque e Anúncios saudáveis";

  const html = buildStockAlertEmailHtml(snapshot);

  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: fromEmail,
      to: recipients,
      subject,
      html,
    }),
  });

  const json = (await res.json().catch(() => ({}))) as { id?: string; message?: string };
  if (!res.ok) {
    return {
      ok: false,
      sent: false,
      recipients_count: recipients.length,
      snapshot: summaryCounts,
      error: json.message || `Resend HTTP ${res.status}`,
    };
  }

  return {
    ok: true,
    sent: true,
    email_id: json.id,
    recipients_count: recipients.length,
    snapshot: summaryCounts,
  };
}
