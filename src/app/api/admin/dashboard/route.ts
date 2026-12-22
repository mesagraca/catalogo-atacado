import { NextResponse } from "next/server";
import { hasAdminAccess } from "@/lib/admin-access";
import { supabaseAdmin } from "@/lib/supabase";
import { trayApiFetch } from "@/lib/tray-client";
import {
  syncRecentTrayOrdersToSupabase,
  loadHistoricalOrdersFromSupabase,
} from "@/lib/tray-orders-sync";
import {
  DEFAULT_PRICING_TAX_CONFIG,
  resolveChannelFeeRules,
  resolveTrayPaymentProfileFromOrder,
  type SitePaymentProfile,
} from "@/lib/pricing-simulator";
import { getShopeeAdsBalance } from "@/lib/shopee-ads-sync";
import { getMetaAdsBalance } from "@/lib/meta-ads-sync";
import marketplacePricesData from "@/data/marketplace_prices.json";

export const maxDuration = 60;
import {
  resolveExactProductCostDetails,
  isOwnProductionTextile,
} from "@/lib/sheet-costs";
import {
  normalizeNearZero,
  resolveCommercialDiscountAmount,
  resolveSellerCommercialDiscountRatio,
} from "@/lib/order-financials";
import type {
  SalesChannel,
  DashboardResponse,
  ChannelPerformance,
  ProductProfitSummary,
  MonthlySalesHistory,
  AdSpendRecord,
  AdPlatform,
  AdSpendSummary,
  DashboardScope,
} from "@/types/dashboard";

interface TrayOrderItem {
  Order: {
    id: string;
    date: string;
    hour?: string;
    status: string;
    total: string;
    partial_total: string;
    discount?: string;
    point_sale?: string;
    shipment?: string;
    shipment_value?: string;
    Customer?: {
      name?: string;
      city?: string;
      state?: string;
    };
  };
}

interface TrayCompleteOrder {
  Order: {
    id: string;
    date: string;
    hour?: string;
    status: string;
    total: string;
    partial_total: string;
    discount?: string;
    point_sale?: string;
    shipment?: string;
    shipment_value?: string;
    payment_method?: string;
    payment_method_type?: string;
    Customer?: {
      name?: string;
      city?: string;
      state?: string;
    };
    ProductsSold?: Array<{
      ProductsSold: {
        product_id: string;
        name: string;
        reference?: string;
        price: string;
        cost_price?: string;
        quantity: string;
        url?: {
          http?: string;
          https?: string;
        };
        ProductSoldImage?: Array<{
          http?: string;
          https?: string;
          thumbs?: {
            "90"?: { http?: string; https?: string };
            "180"?: { http?: string; https?: string };
          };
        }>;
      };
    }>;
  };
}

const CHANNEL_LABELS: Record<SalesChannel, string> = {
  site: "Loja Virtual",
  grupo_vip: "Grupo VIP",
  shopee: "Shopee",
  mercadolivre: "Mercado Livre",
  tiktok: "TikTok Shop",
};

/**
 * Normaliza a string do ponto de venda da Tray para o identificador do canal.
 *
 * @description
 * Mapeia o campo `point_sale` da Tray Commerce para o canal canônico do dashboard:
 * - "SHOPEE" -> "shopee"
 * - "MERCADO LIVRE" -> "mercadolivre"
 * - "TIKTOK SHOP" -> "tiktok"
 * - "PARTICULAR" (pedidos manuais / Grupo VIP via checkout Tray) -> "grupo_vip"
 * - "LOJA VIRTUAL" (ou demais padrões do site) -> "site"
 *
 * @param {string} [raw] - Nome original do ponto de venda vindo do pedido Tray
 * @returns {SalesChannel} Identificador canônico do canal
 * @category Dashboard
 * @since v3.0.0
 */
function resolveSalesChannel(raw?: string): SalesChannel {
  const norm = (raw || "").toUpperCase();
  if (norm.includes("SHOPEE")) return "shopee";
  if (norm.includes("MERCADO")) return "mercadolivre";
  if (norm.includes("TIKTOK")) return "tiktok";
  if (norm.includes("PARTICULAR")) return "grupo_vip";
  return "site";
}

/**
 * Calcula a comissão detalhada exata da plataforma com base nas regras oficiais 2026 de marketplace.
 *
 * @description
 * Centraliza a decomposição de taxas usando `resolveChannelFeeRules` de `pricing-simulator.ts`:
 * - Shopee 2026 (CNPJ): 4 faixas escalonadas + taxa Hub do plano Tray ativo (padrão Start / Lançamento 1,25%).
 * - Mercado Livre 2026 (Premium): 16,5% até R$ 149,99 / 13,5% ≥ R$ 150 + custo operacional/envio
 *   abaixo de R$ 79 + taxa Hub do plano Tray ativo (acima de R$ 79 o frete grátis real é abatido em `sellerShippingCost`).
 * - TikTok Shop 2026 (c/ SFP): 16% + R$ 4 (< R$ 50) ou 12% + R$ 6 (≥ R$ 50) + taxa Hub Tray.
 * - Site / Loja Virtual e Grupo VIP (ambos faturados no sistema da Tray): tarifa dinâmica por
 *   forma de pagamento real do pedido (plano Lançamento/Start):
 *   Pix 0,95% (piso mín. R$ 1,60/pedido) | Cartão 30d 4,39% + R$ 0,39/pedido |
 *   Boleto R$ 2,99/pedido | PDV / Pedido Manual / Outros 1,25%.
 *
 * @param {SalesChannel} channel - Canal de venda
 * @param {number} itemPrice - Preço unitário efetivo de venda
 * @param {number} quantity - Quantidade de itens
 * @param {object} [options] - Opções de cálculo por pedido Tray (tarifa fixa única e forma de pagamento)
 * @returns Decomposição completa da taxa do canal
 * @category Dashboard
 * @since v4.6.0
 */
function calculateDetailedCommission(
  channel: SalesChannel,
  itemPrice: number,
  quantity: number,
  options?: {
    applyOrderFixedFee?: boolean;
    orderFixedFeeWeight?: number;
    sitePaymentProfile?: SitePaymentProfile;
    orderTotalForTier?: number;
  },
): {
  rate_percent: number;
  percentage_amount: number;
  fixed_fee: number;
  total_fee: number;
  effective_rate_percent: number;
  rule_description: string;
} {
  const applyOrderFixedFee = options?.applyOrderFixedFee ?? true;
  const fixedFeeWeight =
    options?.orderFixedFeeWeight != null && Number.isFinite(options.orderFixedFeeWeight)
      ? Math.max(0, options.orderFixedFeeWeight)
      : applyOrderFixedFee
      ? 1
      : 0;
  const itemRevenue = itemPrice * quantity;
  const pricingChannel = channel === "grupo_vip" ? "promo" : channel;
  const isTrayDirectChannel = pricingChannel === "site" || pricingChannel === "promo";
  const effectiveConfig =
    isTrayDirectChannel && options?.sitePaymentProfile
      ? { ...DEFAULT_PRICING_TAX_CONFIG, sitePaymentProfile: options.sitePaymentProfile }
      : DEFAULT_PRICING_TAX_CONFIG;
  const priceForTier =
    isTrayDirectChannel && options?.orderTotalForTier && options.orderTotalForTier > 0
      ? options.orderTotalForTier
      : itemPrice;
  const rules = resolveChannelFeeRules(pricingChannel, priceForTier, effectiveConfig);
  const rate_percent = rules.commissionPercent;
  const fixed_fee = isTrayDirectChannel
    ? quantity > 0
      ? rules.fixedFee * fixedFeeWeight
      : 0
    : rules.fixedFee * quantity;
  const rule_description = rules.ruleNote;

  const percentage_amount = itemRevenue * (rate_percent / 100);
  const total_fee = percentage_amount + fixed_fee;
  const effective_rate_percent =
    itemRevenue > 0 ? (total_fee / itemRevenue) * 100 : rate_percent;

  return {
    rate_percent,
    percentage_amount,
    fixed_fee,
    total_fee,
    effective_rate_percent,
    rule_description,
  };
}

/**
 * Endpoint consolidado de métricas financeiras, vendas e anúncios.
 *
 * @description
 * 1. Valida o acesso administrativo via hasAdminAccess()
 * 2. Carrega tabela de custos do catálogo no Supabase
 * 3. Busca pedidos da Tray Commerce do período solicitado
 * 4. Aplica filtro de escopo ("all" para visão geral ou "textil" para confecção própria)
 * 5. Cruza produtos com CMV auditado da planilha oficial e sinaliza terceiros sem custo
 * 6. Decompõe comissões percentuais (%) e taxas fixas (R$) por canal
 * 7. Agrega histórico de anúncios (marketing_ad_spend) e calcula ROAS
 *
 * @param {Request} request - Requisição HTTP com parâmetros ?days=X&channel=Y&status=Z&scope=W
 * @returns {Promise<NextResponse>} Payload completo DashboardResponse
 * @category Dashboard
 * @since v3.2.0
 */
interface AllTimeCache {
  timestamp: number;
  data: ProductProfitSummary[];
}
let allTimeProductsCache: AllTimeCache | null = null;

interface LiveTrayProductEntry {
  stock: number;
  name?: string;
  sku?: string;
  image_url?: string;
  price?: number;
  cost_price?: number;
  is_active: boolean;
}

interface LiveTrayProductsCache {
  timestamp: number;
  entries: Map<number, LiveTrayProductEntry>;
}
let liveTrayProductsCache: LiveTrayProductsCache | null = null;
const ALL_TIME_CACHE_TTL = 10 * 60 * 1000;

const MONTH_NAMES_PT: Record<string, { short: string; full: string }> = {
  "01": { short: "Jan", full: "Janeiro" },
  "02": { short: "Fev", full: "Fevereiro" },
  "03": { short: "Mar", full: "Março" },
  "04": { short: "Abr", full: "Abril" },
  "05": { short: "Mai", full: "Maio" },
  "06": { short: "Jun", full: "Junho" },
  "07": { short: "Jul", full: "Julho" },
  "08": { short: "Ago", full: "Agosto" },
  "09": { short: "Set", full: "Setembro" },
  "10": { short: "Out", full: "Outubro" },
  "11": { short: "Nov", full: "Novembro" },
  "12": { short: "Dez", full: "Dezembro" },
};

function getMonthlySalesHistory(
  orders: Array<{
    id: string;
    date: string;
    status: string;
    total: string;
    partial_total: string;
    point_sale?: string;
  }>
): MonthlySalesHistory[] {
  const map = new Map<
    string,
    {
      gross_revenue: number;
      orders_count: number;
      by_channel: { site: number; grupo_vip: number; shopee: number; mercado_livre: number; tiktok: number };
    }
  >();

  for (const o of orders) {
    const isCancelled = (o.status || "").toUpperCase().includes("CANCELADO");
    if (isCancelled || !o.date) continue;

    const monthKey = o.date.substring(0, 7); // "YYYY-MM"
    const rev = Number(o.total || o.partial_total || 0);

    const pointSale = (o.point_sale || "").toLowerCase();
    let channel: "site" | "grupo_vip" | "shopee" | "mercado_livre" | "tiktok" = "site";
    if (pointSale.includes("shopee")) {
      channel = "shopee";
    } else if (pointSale.includes("mercado") || pointSale.includes("ml")) {
      channel = "mercado_livre";
    } else if (pointSale.includes("tiktok")) {
      channel = "tiktok";
    } else if (pointSale.includes("particular")) {
      channel = "grupo_vip";
    }

    let item = map.get(monthKey);
    if (!item) {
      item = {
        gross_revenue: 0,
        orders_count: 0,
        by_channel: { site: 0, grupo_vip: 0, shopee: 0, mercado_livre: 0, tiktok: 0 },
      };
      map.set(monthKey, item);
    }

    item.gross_revenue += rev;
    item.orders_count += 1;
    item.by_channel[channel] = (item.by_channel[channel] || 0) + rev;
  }

  const sortedMonths = Array.from(map.keys()).sort();
  const now = new Date();
  const currentMonthKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  const currentDay = now.getDate();
  const daysInCurrentMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();

  const result: MonthlySalesHistory[] = [];

  for (let i = 0; i < sortedMonths.length; i++) {
    const m = sortedMonths[i];
    const data = map.get(m)!;
    const [year, monthStr] = m.split("-");
    const nameObj = MONTH_NAMES_PT[monthStr] || { short: monthStr, full: monthStr };
    const label = `${nameObj.short}/${year.slice(2)}`;
    const full_label = `${nameObj.full} de ${year}`;
    const avgTicket = data.orders_count > 0 ? data.gross_revenue / data.orders_count : 0;

    let growth_percent: number | null = null;
    if (i > 0) {
      const prevData = map.get(sortedMonths[i - 1])!;
      if (prevData.gross_revenue > 0) {
        growth_percent = ((data.gross_revenue - prevData.gross_revenue) / prevData.gross_revenue) * 100;
      }
    }

    const is_current_month = m === currentMonthKey;
    let projected_revenue: number | undefined = undefined;
    if (is_current_month && currentDay > 0) {
      projected_revenue = (data.gross_revenue / currentDay) * daysInCurrentMonth;
    }

    result.push({
      month: m,
      label,
      full_label,
      gross_revenue: data.gross_revenue,
      orders_count: data.orders_count,
      average_ticket: avgTicket,
      growth_percent,
      is_current_month,
      projected_revenue,
      by_channel: data.by_channel,
    });
  }

  return result;
}

async function getAllTimeProducts(
  allHistoricalOrders: TrayCompleteOrder[],
  costMapByTrayId: Map<number, { cost: number; sku: string; name: string; image_url?: string; stock?: number }>,
  costMapBySku: Map<string, { cost: number; name: string; image_url?: string; stock?: number }>,
  liveTrayProductsMap: Map<number, LiveTrayProductEntry>,
  mktPricesMap: Record<string, { sku: string; base_price?: number; channels?: Record<string, number | undefined> }>
): Promise<ProductProfitSummary[]> {
  if (allTimeProductsCache && Date.now() - allTimeProductsCache.timestamp < ALL_TIME_CACHE_TTL) {
    return allTimeProductsCache.data;
  }

  try {
    const productStats = new Map<
      string,
      {
        product_id: string | number;
        sku: string;
        name: string;
        image_url?: string;
        stock_quantity?: number;
        channel: SalesChannel;
        units_sold: number;
        total_revenue: number;
        total_cost: number;
        total_commissions: number;
        percentage_commissions: number;
        fixed_fees: number;
        is_own_production: boolean;
        has_missing_cost: boolean;
      }
    >();

    for (const orderWrap of allHistoricalOrders) {
      const order = orderWrap.Order;
      if ((order.status || "").toUpperCase().includes("CANCELADO")) {
        continue;
      }

      const channel = resolveSalesChannel(order.point_sale);
      const productsSubtotal = Number(order.partial_total || 0);
      const discountValue = Number(order.discount || 0);
      const orderTotalVal = Number(order.total || 0);
      const orderShipVal = Number(order.shipment_value || 0);
      const discountRatio = resolveSellerCommercialDiscountRatio(
        channel,
        productsSubtotal,
        discountValue,
        orderTotalVal,
        orderShipVal,
      );

      const histPaymentProfile =
        channel === "site" || channel === "grupo_vip"
          ? resolveTrayPaymentProfileFromOrder(
              order.payment_method,
              order.payment_method_type,
              channel === "grupo_vip",
            )
          : undefined;
      const histOrderBaseForTier =
        orderTotalVal > 0
          ? orderTotalVal
          : Math.max(0, productsSubtotal - discountValue);
      const histItemsList = order.ProductsSold || [];
      const histItemsGrossSum = histItemsList.reduce(
        (acc, it) => acc + Number(it.ProductsSold.price || 0) * Number(it.ProductsSold.quantity || 1) * discountRatio,
        0,
      );
      for (const item of histItemsList) {
        const s = item.ProductsSold;
        const skuKey = (s.reference || "").toUpperCase().trim();
        const mapKey = `${channel}:${skuKey || s.product_id}`;

        const qty = Number(s.quantity || 1);
        const itemPrice = Number(s.price || 0) * discountRatio;
        const itemRevenue = itemPrice * qty;

        const dbInfo = costMapBySku.get(skuKey) || costMapByTrayId.get(Number(s.product_id));
        const liveInfo = liveTrayProductsMap.get(Number(s.product_id));

        const fallbackCost = liveInfo?.cost_price || dbInfo?.cost || Number(s.cost_price || 0);
        const costDetails = resolveExactProductCostDetails(
          liveInfo?.name || s.name,
          liveInfo?.sku || skuKey,
          fallbackCost,
          itemPrice
        );
        const itemCost = (costDetails.cost || 0) * qty;

        const histFixedWeight =
          histItemsGrossSum > 0
            ? itemRevenue / histItemsGrossSum
            : histItemsList.length > 0
            ? 1 / histItemsList.length
            : 1;
        const comm = calculateDetailedCommission(channel, itemPrice, qty, {
          orderFixedFeeWeight: histFixedWeight,
          sitePaymentProfile: histPaymentProfile,
          orderTotalForTier: histOrderBaseForTier,
        });

        const img = liveInfo?.image_url ||
                  s.ProductSoldImage?.[0]?.thumbs?.["90"]?.https ||
                  s.ProductSoldImage?.[0]?.thumbs?.["90"]?.http ||
                  s.ProductSoldImage?.[0]?.https ||
                  s.ProductSoldImage?.[0]?.http ||
                  dbInfo?.image_url;

        const stock = liveInfo?.stock ?? dbInfo?.stock ?? 0;

        if (!productStats.has(mapKey)) {
          productStats.set(mapKey, {
            product_id: s.product_id,
            sku: liveInfo?.sku || s.reference || `PRD-${s.product_id}`,
            name: liveInfo?.name || s.name,
            image_url: img,
            stock_quantity: stock,
            channel,
            units_sold: 0,
            total_revenue: 0,
            total_cost: 0,
            total_commissions: 0,
            percentage_commissions: 0,
            fixed_fees: 0,
            is_own_production: isOwnProductionTextile(s.name, skuKey),
            has_missing_cost: costDetails.has_missing_cost || costDetails.cost === 0,
          });
        }

        const curr = productStats.get(mapKey)!;
        curr.units_sold += qty;
        curr.total_revenue += itemRevenue;
        curr.total_cost += itemCost;
        curr.total_commissions += comm.total_fee;
        curr.percentage_commissions += comm.percentage_amount;
        curr.fixed_fees += comm.fixed_fee;
        if (!curr.image_url && img) curr.image_url = img;
      }
    }

    const result: ProductProfitSummary[] = Array.from(productStats.values()).map((p) => {
      const net = p.has_missing_cost ? 0 : (p.total_revenue - p.total_cost - p.total_commissions);
      const skuKey = (p.sku || "").toUpperCase().trim();
      const mktInfo = mktPricesMap[skuKey];
      const channelKey = p.channel;
      const channelListingPrice = mktInfo?.channels?.[channelKey];
      const unitAvgPrice = p.units_sold > 0 ? p.total_revenue / p.units_sold : 0;
      const resolvedBasePrice = mktInfo?.base_price;

      return {
        product_id: p.product_id,
        sku: p.sku,
        name: p.name,
        image_url: p.image_url,
        stock_quantity: p.stock_quantity,
        main_channel: CHANNEL_LABELS[p.channel],
        units_sold: p.units_sold,
        total_revenue: p.total_revenue,
        total_cost: p.total_cost,
        total_commissions: p.total_commissions,
        percentage_commissions: p.percentage_commissions,
        fixed_fees: p.fixed_fees,
        base_price: resolvedBasePrice,
        channel_listing_price: channelListingPrice,
        unit_avg_price: unitAvgPrice,
        net_profit: net,
        net_margin_percent: p.total_revenue > 0 && !p.has_missing_cost ? (net / p.total_revenue) * 100 : 0,
        is_own_production: p.is_own_production,
        has_missing_cost: p.has_missing_cost,
        is_active: true,
      };
    }).sort((a, b) => b.units_sold - a.units_sold);

    allTimeProductsCache = { timestamp: Date.now(), data: result };
    return result;
  } catch (err) {
    console.error("Error fetching all-time products:", err);
    return [];
  }
}

export async function GET(request: Request) {
  const isAuthorized = await hasAdminAccess();
  if (!isAuthorized) {
    return NextResponse.json({ message: "Não autorizado." }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const rawStartDate = searchParams.get("start_date");
  const rawEndDate = searchParams.get("end_date");
  const isAllTimePeriod = searchParams.get("period") === "all";

  let startDate: string;
  let endDate: string;
  let days: number;

  if (rawStartDate && rawEndDate) {
    startDate = rawStartDate;
    endDate = rawEndDate;
    const diffMs =
      new Date(`${endDate}T12:00:00`).getTime() - new Date(`${startDate}T12:00:00`).getTime();
    days = Math.max(1, Math.round(diffMs / (24 * 60 * 60 * 1000)) + 1);
  } else {
    days = Math.max(1, Number(searchParams.get("days") || 30));
    const startDateObj = new Date(Date.now() - (days - 1) * 24 * 60 * 60 * 1000);
    startDate = startDateObj.toISOString().split("T")[0];
    endDate = new Date().toISOString().split("T")[0];
  }

  const channelFilter = searchParams.get("channel") || "all";
  const statusParam = searchParams.get("status") || "approved"; // "approved" (padrão), "all", "pending", "cancelled"
  const scope: DashboardScope = searchParams.get("scope") === "textil" ? "textil" : "all";
  const isRefresh = searchParams.get("refresh") === "1";

  if (isRefresh) {
    allTimeProductsCache = null;
    liveTrayProductsCache = null;
  }

  try {
    // 1. Carregar produtos do Supabase para mapa de custos, imagens e estoque
    const costMapByTrayId = new Map<
      number,
      { cost: number; sku: string; name: string; image_url?: string; stock?: number }
    >();
    const costMapBySku = new Map<
      string,
      { cost: number; name: string; image_url?: string; stock?: number }
    >();

    if (supabaseAdmin) {
      const { data: dbProducts } = await supabaseAdmin
        .from("produtos")
        .select("id, name, sku, cost_price, tray_product_id, media, stock");

      if (dbProducts) {
        for (const p of dbProducts) {
          const cost = Number(p.cost_price || 0);
          let image_url: string | undefined = undefined;
          if (Array.isArray(p.media) && p.media.length > 0) {
            const first = p.media[0];
            image_url =
              typeof first === "string"
                ? first
                : first?.url || first?.https || first?.http;
          } else if (p.media && typeof p.media === "object") {
            const mediaObj = p.media as any;
            const imagesArr = Array.isArray(mediaObj.images) ? mediaObj.images : [];
            if (imagesArr.length > 0) {
              const first = imagesArr[0];
              image_url =
                typeof first === "string"
                  ? first
                  : first?.url || first?.https || first?.http || first?.url_webp;
            }
          }
          const stock = p.stock != null ? Number(p.stock) : undefined;
          if (p.tray_product_id) {
            costMapByTrayId.set(Number(p.tray_product_id), {
              cost,
              sku: p.sku,
              name: p.name,
              image_url,
              stock,
            });
          }
          if (p.sku) {
            costMapBySku.set(p.sku.toUpperCase(), {
              cost,
              name: p.name,
              image_url,
              stock,
            });
          }
        }
      }
    }

    // 2. Sincronizar pedidos recentes da Tray para o Supabase e carregar histórico completo
    let trayWarning: string | null = null;
    const syncRes = await syncRecentTrayOrdersToSupabase({ force: isRefresh });
    if (syncRes.warning) {
      trayWarning = syncRes.warning;
    }

    let allHistoricalCompleteOrders: TrayCompleteOrder[] = [];
    try {
      allHistoricalCompleteOrders = (await loadHistoricalOrdersFromSupabase()) as TrayCompleteOrder[];
    } catch (dbErr: unknown) {
      const msg = dbErr instanceof Error ? dbErr.message : String(dbErr);
      console.warn("[Dashboard:API] Falha ao ler tray_orders_history do Supabase:", msg);
    }

    // Fallback de segurança caso a tabela histórica esteja vazia
    if (allHistoricalCompleteOrders.length === 0) {
      try {
        let fallbackPage = 1;
        const fallbackSummaries: TrayOrderItem[] = [];
        while (fallbackPage <= 10) {
          const res = await trayApiFetch<{ Orders?: TrayOrderItem[]; paging?: { total: number } }>(
            `orders?sort=id_desc&limit=50&page=${fallbackPage}`,
          );
          const list = res?.Orders || [];
          if (!list.length) break;
          fallbackSummaries.push(...list);
          if (fallbackSummaries.length >= Number(res?.paging?.total || 0)) break;
          fallbackPage++;
        }
        allHistoricalCompleteOrders = fallbackSummaries.map((item) => ({
          Order: {
            ...item.Order,
            ProductsSold: [],
          },
        }));
      } catch (trayErr: unknown) {
        const msg = trayErr instanceof Error ? trayErr.message : String(trayErr);
        trayWarning = `Conexão com a Tray Commerce temporariamente indisponível (${msg}). O catálogo e anúncios continuam operando normalmente.`;
      }
    }

    // Quando period=all, ajusta startDate automaticamente para o primeiro pedido histórico da loja
    if (isAllTimePeriod) {
      const validDates = allHistoricalCompleteOrders
        .map((o) => String(o.Order.date || "").split(" ")[0])
        .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
        .sort();
      endDate = new Date().toISOString().split("T")[0];
      startDate = validDates[0] || endDate;
      const diffMs =
        new Date(`${endDate}T12:00:00`).getTime() - new Date(`${startDate}T12:00:00`).getTime();
      days = Math.max(1, Math.round(diffMs / (24 * 60 * 60 * 1000)) + 1);
    }

    // Calcular KPIs oficiais do período selecionado [startDate, endDate]
    const periodOrders = allHistoricalCompleteOrders.filter((o) => {
      const orderDate = String(o.Order.date || "").split(" ")[0];
      return orderDate >= startDate && orderDate <= endDate;
    });

    let trayTotalOrdersRevenue = 0;
    let trayProductsSoldRevenue = 0;
    let trayActiveCount = 0;
    let trayActiveRevenue = 0;
    let trayCancelledCount = 0;
    let trayCancelledRevenue = 0;

    for (const item of periodOrders) {
      const o = item.Order;
      const tot = Number(o.total || o.partial_total || 0);
      const part = Number(o.partial_total || 0);
      const isCancelled = (o.status || "").toUpperCase().includes("CANCELADO");

      trayTotalOrdersRevenue += tot;
      trayProductsSoldRevenue += part;

      if (isCancelled) {
        trayCancelledCount += 1;
        trayCancelledRevenue += tot;
      } else {
        trayActiveCount += 1;
        trayActiveRevenue += tot;
      }
    }

    const trayAvgTicket =
      periodOrders.length > 0 ? trayTotalOrdersRevenue / periodOrders.length : 0;

    // 3. Filtrar pedidos completos conforme o status selecionado (já hidratados no Supabase)
    const completeOrders: TrayCompleteOrder[] = periodOrders.filter((o) => {
      const status = (o.Order.status || "").toUpperCase();
      if (statusParam === "approved") {
        return !status.includes("CANCELADO");
      }
      if (statusParam === "pending") {
        return status.includes("AGUARDANDO") || status.includes("PENDENTE");
      }
      if (statusParam === "cancelled") {
        return status.includes("CANCELADO");
      }
      return true;
    });

    // 3.1. Buscar dados de estoque e catálogo AO VIVO na Tray API com cache em memória (TTL 10min)
    const uniqueProductIds = new Set<number>();
    for (const item of completeOrders) {
      for (const pSold of item.Order.ProductsSold || []) {
        const pId = Number(pSold.ProductsSold.product_id);
        if (pId > 0) uniqueProductIds.add(pId);
      }
    }

    interface TrayProductDirect {
      id: string | number;
      name: string;
      reference?: string;
      stock: string | number;
      price?: string | number;
      cost_price?: string | number;
      available?: string | number;
      active?: string | number;
      ProductImage?: Array<{
        https?: string;
        http?: string;
        thumbs?: {
          "90"?: { https?: string; http?: string };
          "180"?: { https?: string; http?: string };
        };
      }>;
    }

    const hasValidProductCache =
      liveTrayProductsCache && Date.now() - liveTrayProductsCache.timestamp < ALL_TIME_CACHE_TTL;
    const liveTrayProductsMap = hasValidProductCache
      ? new Map<number, LiveTrayProductEntry>(liveTrayProductsCache!.entries)
      : new Map<number, LiveTrayProductEntry>();

    const missingProductIds = Array.from(uniqueProductIds).filter(
      (pid) => !liveTrayProductsMap.has(pid),
    );
    const prodConcurrency = 6;
    for (let i = 0; i < missingProductIds.length; i += prodConcurrency) {
      const chunk = missingProductIds.slice(i, i + prodConcurrency);
      const chunkPromises = chunk.map(async (pid) => {
        try {
          const res = await trayApiFetch<{ Product: TrayProductDirect }>(`products/${pid}`);
          if (res && res.Product) {
            const p = res.Product;
            const stockNum = Math.max(0, Number(p.stock || 0));
            const img =
              p.ProductImage?.[0]?.thumbs?.["90"]?.https ||
              p.ProductImage?.[0]?.thumbs?.["90"]?.http ||
              p.ProductImage?.[0]?.https ||
              p.ProductImage?.[0]?.http;

            const isAvail = p.available === "1" || p.available === 1 || p.available == null;
            const isAct = p.active === "1" || p.active === 1 || p.active == null;
            const isActiveProduct = isAvail && isAct;

            liveTrayProductsMap.set(pid, {
              stock: stockNum,
              name: p.name,
              sku: p.reference,
              image_url: img,
              price: Number(p.price || 0),
              cost_price: Number(p.cost_price || 0),
              is_active: isActiveProduct,
            });
          }
        } catch {
          // Fallback gracioso
        }
      });
      await Promise.all(chunkPromises);
    }

    liveTrayProductsCache = {
      timestamp: Date.now(),
      entries: new Map(liveTrayProductsMap),
    };

    // 4. Estruturas para acumulação
    const channelStats: Record<
      SalesChannel,
      {
        count: number;
        gross: number;
        cost: number;
        commissions: number;
        percentage_commissions: number;
        fixed_fees: number;
        seller_shipping: number;
        known_cost_gross: number;
        known_cost_net_profit: number;
      }
    > = {
      site: { count: 0, gross: 0, cost: 0, commissions: 0, percentage_commissions: 0, fixed_fees: 0, seller_shipping: 0, known_cost_gross: 0, known_cost_net_profit: 0 },
      grupo_vip: { count: 0, gross: 0, cost: 0, commissions: 0, percentage_commissions: 0, fixed_fees: 0, seller_shipping: 0, known_cost_gross: 0, known_cost_net_profit: 0 },
      shopee: { count: 0, gross: 0, cost: 0, commissions: 0, percentage_commissions: 0, fixed_fees: 0, seller_shipping: 0, known_cost_gross: 0, known_cost_net_profit: 0 },
      mercadolivre: { count: 0, gross: 0, cost: 0, commissions: 0, percentage_commissions: 0, fixed_fees: 0, seller_shipping: 0, known_cost_gross: 0, known_cost_net_profit: 0 },
      tiktok: { count: 0, gross: 0, cost: 0, commissions: 0, percentage_commissions: 0, fixed_fees: 0, seller_shipping: 0, known_cost_gross: 0, known_cost_net_profit: 0 },
    };

    const productStats = new Map<
      string,
      {
        id: string | number;
        sku: string;
        name: string;
        image_url?: string;
        stock_quantity?: number;
        channel: SalesChannel;
        base_price?: number;
        units: number;
        revenue: number;
        cost: number;
        commissions: number;
        percentage_commissions: number;
        fixed_fees: number;
        is_own_production: boolean;
        has_missing_cost: boolean;
        is_active: boolean;
      }
    >();

    const recentOrdersList: DashboardResponse["recent_orders"] = [];
    const dailyMap = new Map<
      string,
      { date: string; gross_revenue: number; net_profit: number; orders_count: number }
    >();

    let totalGrossRevenue = 0;
    let totalCustomerPaid = 0;
    let totalShippingCost = 0;
    let totalSellerShippingCost = 0;
    let totalThirdPartyShippingCost = 0;
    let totalItemsRevenue = 0;
    let totalCmvCost = 0;
    let totalCommissions = 0;
    let totalKnownCostGross = 0;
    let totalKnownCostOperationalProfit = 0;
    let matchingOrdersCount = 0;
    let totalMissingCostsCount = 0;

    for (const item of completeOrders) {
      const order = item.Order;
      const channel = resolveSalesChannel(order.point_sale);

      if (channelFilter !== "all" && channel !== channelFilter) {
        continue;
      }

      const productsSold = order.ProductsSold || [];
      const productsSubtotal = Number(order.partial_total || 0);
      const shipmentValue = Number(order.shipment_value || 0);
      const discountValue = Number(order.discount || 0);
      const orderTotalValue = Number(order.total || 0);

      // Fator de ajuste apenas para desconto comercial real suportado pela loja (Site e Grupo VIP),
      // incluindo descontos implícitos de pagamento (ex.: 10% OFF no Pix).
      // Em marketplaces (Shopee, ML e TikTok), `discount` na Tray registra frete grátis / cupons da plataforma.
      const discountRatio = resolveSellerCommercialDiscountRatio(
        channel,
        productsSubtotal,
        discountValue,
        orderTotalValue,
        shipmentValue,
      );

      let orderRevenue = 0;
      let orderCmv = 0;
      let orderUnits = 0;
      let orderPercentageComm = 0;
      let orderFixedFees = 0;
      let orderTotalCommission = 0;
      let orderHasMissingCost = false;
      let orderCommissionRuleLabel: string | undefined = undefined;
      const orderPaymentProfile =
        channel === "site" || channel === "grupo_vip"
          ? resolveTrayPaymentProfileFromOrder(
              order.payment_method,
              order.payment_method_type,
              channel === "grupo_vip",
            )
          : undefined;
      const orderBaseForTier =
        orderTotalValue > 0
          ? orderTotalValue
          : Math.max(0, productsSubtotal - discountValue);
      const orderItemsNetGrossSum = productsSold.reduce(
        (acc, pSold) =>
          acc +
          Number(pSold.ProductsSold.price || 0) *
            discountRatio *
            Number(pSold.ProductsSold.quantity || 1),
        0,
      );
      const orderItems: NonNullable<DashboardResponse["recent_orders"][number]["items"]> = [];

      for (const pSold of productsSold) {
        const prod = pSold.ProductsSold;
        const qty = Number(prod.quantity || 1);
        const itemPrice = Number(prod.price || 0);
        const effectivePrice = itemPrice * discountRatio;
        const itemRevenue = effectivePrice * qty;

        const trayId = Number(prod.product_id);
        const skuKey = (prod.reference || "").toUpperCase();

        const liveTrayProduct = liveTrayProductsMap.get(trayId);

        let dbCost = 0;
        let dbImg: string | undefined = undefined;
        let dbStock: number | undefined = undefined;

        if (costMapByTrayId.has(trayId)) {
          const entry = costMapByTrayId.get(trayId)!;
          dbCost = entry.cost;
          dbImg = entry.image_url;
          dbStock = entry.stock;
        } else if (costMapBySku.has(skuKey)) {
          const entry = costMapBySku.get(skuKey)!;
          dbCost = entry.cost;
          dbImg = entry.image_url;
          dbStock = entry.stock;
        }

        let resolvedStock: number | undefined = undefined;
        if (liveTrayProduct && liveTrayProduct.stock != null) {
          resolvedStock = liveTrayProduct.stock;
        } else if (dbStock != null) {
          resolvedStock = Math.max(0, dbStock);
        }

        const costDetails = resolveExactProductCostDetails(
          liveTrayProduct?.name || prod.name,
          liveTrayProduct?.sku || prod.reference,
          dbCost || liveTrayProduct?.cost_price || Number(prod.cost_price || 0),
          effectivePrice,
        );

        // Se o escopo for 'textil', filtra apenas itens de produção própria
        if (scope === "textil" && !costDetails.is_own_production) {
          continue;
        }

        if (costDetails.has_missing_cost) {
          orderHasMissingCost = true;
          totalMissingCostsCount += 1;
        }

        const itemFixedFeeWeight =
          orderItemsNetGrossSum > 0
            ? itemRevenue / orderItemsNetGrossSum
            : productsSold.length > 0
            ? 1 / productsSold.length
            : 1;
        const comm = calculateDetailedCommission(channel, effectivePrice, qty, {
          orderFixedFeeWeight: itemFixedFeeWeight,
          sitePaymentProfile: orderPaymentProfile,
          orderTotalForTier: orderBaseForTier,
        });
        if (!orderCommissionRuleLabel && comm.rule_description) {
          orderCommissionRuleLabel = comm.rule_description;
        }
        const itemCost = costDetails.cost * qty;
        const itemNetProfit = costDetails.has_missing_cost
          ? 0
          : itemRevenue - itemCost - comm.total_fee;

        const unitCost = costDetails.cost;
        const unitCommission = qty > 0 ? comm.total_fee / qty : 0;
        const unitNetProfit = costDetails.has_missing_cost
          ? 0
          : effectivePrice - unitCost - unitCommission;
        const itemMarginPercent =
          !costDetails.has_missing_cost && effectivePrice > 0
            ? (unitNetProfit / effectivePrice) * 100
            : 0;

        orderRevenue += itemRevenue;
        orderCmv += itemCost;
        orderUnits += qty;
        orderPercentageComm += comm.percentage_amount;
        orderFixedFees += comm.fixed_fee;
        orderTotalCommission += comm.total_fee;

        const itemThumb =
          prod.ProductSoldImage?.[0]?.thumbs?.["90"]?.https ||
          prod.ProductSoldImage?.[0]?.thumbs?.["90"]?.http ||
          liveTrayProduct?.image_url ||
          prod.ProductSoldImage?.[0]?.https ||
          prod.ProductSoldImage?.[0]?.http ||
          dbImg;

        const itemProdUrl =
          prod.url?.https ||
          prod.url?.http ||
          undefined;

        orderItems.push({
          product_id: prod.product_id,
          name: liveTrayProduct?.name || prod.name,
          sku: liveTrayProduct?.sku || prod.reference || "S/ REF",
          price: itemPrice,
          quantity: qty,
          unit_cost: unitCost,
          cost: unitCost,
          unit_commission: unitCommission,
          total_commission: comm.total_fee,
          commission_rate_percent: comm.rate_percent,
          commission_percentage_amount: comm.percentage_amount,
          commission_fixed_fee: comm.fixed_fee,
          commission_effective_percent: comm.effective_rate_percent,
          commission_rule_label: comm.rule_description,
          unit_net_profit: unitNetProfit,
          total_net_profit: itemNetProfit,
          net_margin_percent: itemMarginPercent,
          image_url: itemThumb,
          product_url: itemProdUrl,
          stock_quantity: resolvedStock,
          is_own_production: costDetails.is_own_production,
          has_missing_cost: costDetails.has_missing_cost,
          pack_description: costDetails.pack_description,
        });

        const statKey = `${channel}:${liveTrayProduct?.sku || prod.reference || `ID-${prod.product_id}`}`;
        const existing = productStats.get(statKey) || {
          id: prod.product_id,
          sku: liveTrayProduct?.sku || prod.reference || "S/ REF",
          name: liveTrayProduct?.name || prod.name,
          image_url: itemThumb,
          stock_quantity: resolvedStock,
          channel,
          base_price: liveTrayProduct?.price ? Number(liveTrayProduct.price) : undefined,
          units: 0,
          revenue: 0,
          cost: 0,
          commissions: 0,
          percentage_commissions: 0,
          fixed_fees: 0,
          is_own_production: costDetails.is_own_production,
          has_missing_cost: costDetails.has_missing_cost,
          is_active: liveTrayProduct?.is_active ?? true,
        };

        if (!existing.image_url && itemThumb) {
          existing.image_url = itemThumb;
        }
        if (existing.stock_quantity == null && resolvedStock != null) {
          existing.stock_quantity = resolvedStock;
        } else if (resolvedStock != null) {
          existing.stock_quantity = resolvedStock;
        }

        existing.units += qty;
        existing.revenue += itemRevenue;
        existing.cost += itemCost;
        existing.commissions += comm.total_fee;
        existing.percentage_commissions += comm.percentage_amount;
        existing.fixed_fees += comm.fixed_fee;
        productStats.set(statKey, existing);
      }

      // Se o pedido não tem itens no escopo:
      // No escopo restrito 'textil', pula se o pedido só tiver produtos de terceiros.
      // No escopo 'all' (geral), NUNCA descarta o pedido: apura com base nos valores oficiais do pedido da Tray.
      if (orderItems.length === 0) {
        if (scope === "textil") {
          continue;
        }

        orderRevenue = Number(order.partial_total || order.total || 0);
        const comm = calculateDetailedCommission(channel, orderRevenue, 1, {
          applyOrderFixedFee: true,
          sitePaymentProfile: orderPaymentProfile,
          orderTotalForTier: orderBaseForTier,
        });
        if (!orderCommissionRuleLabel && comm.rule_description) {
          orderCommissionRuleLabel = comm.rule_description;
        }
        orderTotalCommission = comm.total_fee;
        orderPercentageComm = comm.percentage_amount;
        orderFixedFees = comm.fixed_fee;
        // Custo médio de fabricação da loja (~37.5% CMV)
        orderCmv = orderRevenue * 0.375;
      }

      matchingOrdersCount += 1;
      const orderEffectiveTotal = orderRevenue; // Faturamento correspondente aos itens elegíveis

      // Custo Real de Frete Suportado pelo Vendedor:
      // No Mercado Livre, para pedidos com subtotal de produtos >= R$ 79, o frete grátis ao comprador é obrigatório e debitado da conta da Mesa & Graça
      const isML = channel === "mercadolivre" || (order.point_sale || "").toLowerCase().includes("mercado");
      const isMLFreeShippingSeller = isML && productsSubtotal >= 79 && (shipmentValue > 0 || discountValue > 0);
      const sellerShippingCost = isMLFreeShippingSeller ? (shipmentValue || discountValue || 0) : 0;
      const thirdPartyShipping = shipmentValue > sellerShippingCost ? shipmentValue - sellerShippingCost : 0;

      const rawOrderNetProfit = normalizeNearZero(
        orderEffectiveTotal - orderCmv - orderTotalCommission - sellerShippingCost,
      );
      const orderNetProfit = orderHasMissingCost ? 0 : rawOrderNetProfit;
      const orderCustomerPaid = Number(order.total || (orderEffectiveTotal + shipmentValue));

      channelStats[channel].count += 1;
      channelStats[channel].gross += orderEffectiveTotal;
      channelStats[channel].cost += orderCmv;
      channelStats[channel].commissions += orderTotalCommission;
      channelStats[channel].percentage_commissions += orderPercentageComm;
      channelStats[channel].fixed_fees += orderFixedFees;
      channelStats[channel].seller_shipping += sellerShippingCost;
      if (!orderHasMissingCost) {
        channelStats[channel].known_cost_gross += orderEffectiveTotal;
        channelStats[channel].known_cost_net_profit += orderNetProfit;
        totalKnownCostGross += orderEffectiveTotal;
        totalKnownCostOperationalProfit += orderNetProfit;
      }

      totalGrossRevenue += orderEffectiveTotal;
      totalCustomerPaid += orderCustomerPaid;
      totalShippingCost += shipmentValue;
      totalSellerShippingCost += sellerShippingCost;
      totalThirdPartyShippingCost += thirdPartyShipping;
      totalItemsRevenue += orderRevenue;
      totalCmvCost += orderCmv;
      totalCommissions += orderTotalCommission;

      // Agregação na linha do tempo diária
      const orderDateKey = order.date ? order.date.split(" ")[0] : "";
      if (orderDateKey) {
        const dayEntry = dailyMap.get(orderDateKey) || {
          date: orderDateKey,
          gross_revenue: 0,
          net_profit: 0,
          orders_count: 0,
        };
        dayEntry.gross_revenue += orderEffectiveTotal;
        dayEntry.net_profit += orderNetProfit;
        dayEntry.orders_count += 1;
        dailyMap.set(orderDateKey, dayEntry);
      }

      const orderNetMarginPercent = orderHasMissingCost
        ? 0
        : normalizeNearZero(
            orderEffectiveTotal > 0 ? (orderNetProfit / orderEffectiveTotal) * 100 : 0,
            0.05,
          );

      // Apenas canais diretos (Site e Grupo VIP) possuem desconto comercial suportado pela loja;
      // em marketplaces, `discount` na Tray registra frete grátis e cupons pagos pela plataforma.
      const commercialDiscount = resolveCommercialDiscountAmount(
        channel,
        discountValue,
        productsSubtotal,
        orderTotalValue,
        shipmentValue,
      );

      recentOrdersList.push({
        id: order.id,
        date: order.date,
        hour: order.hour || undefined,
        channel,
        channel_label: CHANNEL_LABELS[channel],
        status: order.status,
        customer_city: order.Customer?.city,
        customer_state: order.Customer?.state,
        shipment_name: order.shipment || undefined,
        payment_method: order.payment_method || undefined,
        payment_method_type: order.payment_method_type || undefined,
        total: Number(order.total || orderEffectiveTotal),
        products_subtotal: productsSubtotal,
        shipment_value: shipmentValue,
        seller_shipping_cost: sellerShippingCost,
        discount_value: commercialDiscount,
        net_profit: orderNetProfit,
        net_margin_percent: orderNetMarginPercent,
        items_count: orderUnits,
        commission_amount: orderTotalCommission,
        commission_percentage_amount: orderPercentageComm,
        commission_fixed_fee: orderFixedFees,
        commission_rule_label: orderCommissionRuleLabel,
        cost_amount: orderCmv,
        has_missing_cost: orderHasMissingCost,
        items: orderItems,
      });
    }

    // 5. Buscar dados de anúncios no Supabase
    let totalAdSpend = 0;
    const adSummaryByPlatform: Record<
      AdPlatform,
      { spent: number; imp: number; clk: number; conv: number; lastSyncedAt: string | null }
    > = {
      shopee_ads: { spent: 0, imp: 0, clk: 0, conv: 0, lastSyncedAt: null },
      mercado_ads: { spent: 0, imp: 0, clk: 0, conv: 0, lastSyncedAt: null },
      tiktok_ads: { spent: 0, imp: 0, clk: 0, conv: 0, lastSyncedAt: null },
      meta_ads: { spent: 0, imp: 0, clk: 0, conv: 0, lastSyncedAt: null },
      google_ads: { spent: 0, imp: 0, clk: 0, conv: 0, lastSyncedAt: null },
    };
    let latestAdsSyncedAt: string | null = null;
    let recentAdRecords: AdSpendRecord[] = [];

    if (supabaseAdmin) {
      const { data: adsData } = await supabaseAdmin
        .from("marketing_ad_spend")
        .select("*")
        .gte("date", startDate)
        .lte("date", endDate)
        .order("date", { ascending: false });

      if (adsData) {
        recentAdRecords = adsData as AdSpendRecord[];
        for (const ad of recentAdRecords) {
          const spent = Number(ad.amount_spent || 0);
          totalAdSpend += spent;
          const p = ad.platform as AdPlatform;
          const syncTs = ad.updated_at || ad.created_at || null;
          if (syncTs && (!latestAdsSyncedAt || syncTs > latestAdsSyncedAt)) {
            latestAdsSyncedAt = syncTs;
          }
          if (adSummaryByPlatform[p]) {
            adSummaryByPlatform[p].spent += spent;
            adSummaryByPlatform[p].imp += Number(ad.impressions || 0);
            adSummaryByPlatform[p].clk += Number(ad.clicks || 0);
            adSummaryByPlatform[p].conv += Number(ad.conversions || 0);
            if (syncTs && (!adSummaryByPlatform[p].lastSyncedAt || syncTs > adSummaryByPlatform[p].lastSyncedAt)) {
              adSummaryByPlatform[p].lastSyncedAt = syncTs;
            }
          }
        }
      }
    }

    // 6. Montar retorno final estruturado (excluindo pedidos sem custo do Lucro Líquido para evitar margem fantasma)
    const operationalProfit = totalKnownCostOperationalProfit;
    const finalNetProfit = operationalProfit - totalAdSpend;

    const channelsArray: ChannelPerformance[] = (
      Object.keys(channelStats) as SalesChannel[]
    ).map((c) => {
      const s = channelStats[c];
      const net = s.known_cost_net_profit;
      const effectiveRate = s.gross > 0 ? (s.commissions / s.gross) * 100 : 0;
      return {
        channel: c,
        channel_name: CHANNEL_LABELS[c],
        orders_count: s.count,
        gross_revenue: s.gross,
        product_cost: s.cost,
        commissions: s.commissions,
        percentage_commissions: s.percentage_commissions,
        fixed_fees: s.fixed_fees,
        seller_shipping: s.seller_shipping,
        effective_commission_rate: effectiveRate,
        net_profit: net,
        net_margin_percent: s.known_cost_gross > 0 ? (net / s.known_cost_gross) * 100 : 0,
      };
    });

    const mktPricesMap = marketplacePricesData as Record<
      string,
      {
        sku: string;
        base_price?: number;
        channels?: Record<string, number | undefined>;
      }
    >;

    const productsArray: ProductProfitSummary[] = Array.from(productStats.values())
      .map((p) => {
        const net = p.has_missing_cost ? 0 : (p.revenue - p.cost - p.commissions);
        const skuKey = (p.sku || "").toUpperCase().trim();
        const mktInfo = mktPricesMap[skuKey];
        const channelKey = p.channel; // 'shopee' | 'mercadolivre' | 'site' | 'grupo_vip' | 'tiktok'
        const channelListingPrice =
          mktInfo?.channels?.[channelKey] ?? (channelKey === "grupo_vip" ? mktInfo?.channels?.site : undefined);
        const unitAvgPrice = p.units > 0 ? p.revenue / p.units : 0;
        const resolvedBasePrice = p.base_price ?? mktInfo?.base_price;

        return {
          product_id: p.id,
          sku: p.sku,
          name: p.name,
          image_url: p.image_url,
          stock_quantity: p.stock_quantity,
          main_channel: CHANNEL_LABELS[p.channel],
          units_sold: p.units,
          total_revenue: p.revenue,
          total_cost: p.cost,
          total_commissions: p.commissions,
          percentage_commissions: p.percentage_commissions,
          fixed_fees: p.fixed_fees,
          base_price: resolvedBasePrice,
          channel_listing_price: channelListingPrice,
          unit_avg_price: unitAvgPrice,
          net_profit: net,
          net_margin_percent: p.revenue > 0 && !p.has_missing_cost ? (net / p.revenue) * 100 : 0,
          is_own_production: p.is_own_production,
          has_missing_cost: p.has_missing_cost,
          is_active: p.is_active,
        };
      })
      .sort((a, b) => b.units_sold - a.units_sold);

    const platformLabels: Record<AdPlatform, string> = {
      meta_ads: "Meta Ads (Instagram & Facebook)",
      shopee_ads: "Shopee Ads",
      mercado_ads: "Mercado Ads (Mercado Livre)",
      tiktok_ads: "TikTok Ads",
      google_ads: "Google Ads",
    };

    const activeAdPlatforms: AdPlatform[] = ["meta_ads", "shopee_ads", "mercado_ads", "tiktok_ads"];
    const platformToChannel: Record<AdPlatform, SalesChannel> = {
      shopee_ads: "shopee",
      mercado_ads: "mercadolivre",
      tiktok_ads: "tiktok",
      meta_ads: "site",
      google_ads: "site",
    };

    // Consultar saldo/créditos restantes de Shopee Ads e Meta Ads em paralelo (cache 5min, fallback gracioso)
    const [shopeeBalSettled, metaBalSettled] = await Promise.allSettled([
      getShopeeAdsBalance(),
      getMetaAdsBalance(),
    ]);
    const shopeeBal =
      shopeeBalSettled.status === "fulfilled" ? shopeeBalSettled.value : { available: false, balance: null };
    const metaBal =
      metaBalSettled.status === "fulfilled"
        ? metaBalSettled.value
        : { available: false, balance: null, is_prepay: false };

    const activeSpendDaysByPlatform: Record<string, { days: number; recent7dSpend: number; recent7dDays: number }> = {};
    const sevenDaysAgoIso = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString().split("T")[0];
    for (const rec of recentAdRecords) {
      const spent = Number(rec.amount_spent || 0);
      if (spent <= 0) continue;
      const cur = activeSpendDaysByPlatform[rec.platform] || { days: 0, recent7dSpend: 0, recent7dDays: 0 };
      cur.days += 1;
      if (rec.date >= sevenDaysAgoIso) {
        cur.recent7dSpend += spent;
        cur.recent7dDays += 1;
      }
      activeSpendDaysByPlatform[rec.platform] = cur;
    }

    const adSummaryArray: AdSpendSummary[] = activeAdPlatforms.map((p) => {
      const info = adSummaryByPlatform[p] || { spent: 0, imp: 0, clk: 0, conv: 0, lastSyncedAt: null };
      const chKey = platformToChannel[p];
      // Meta Ads / Google Ads captam vendas tanto na Loja Virtual direta quanto no Grupo VIP (checkout Tray)
      const chRevenue =
        p === "meta_ads" || p === "google_ads"
          ? (channelStats.site?.gross || 0) + (channelStats.grupo_vip?.gross || 0)
          : channelStats[chKey]?.gross || 0;
      // ROAS atribuído rigorosamente ao faturamento do(s) canal(is) correspondente(s)
      const platformRoas = info.spent > 0 && chRevenue > 0 ? chRevenue / info.spent : 0;

      let remainingBalance: number | null = null;
      let balanceLabel = "API não conectada";
      let balanceStatus: "ok" | "low" | "critical" | "unavailable" = "unavailable";

      if (p === "shopee_ads") {
        if (shopeeBal.available && shopeeBal.balance !== null) {
          remainingBalance = shopeeBal.balance;
          balanceLabel = "Saldo Shopee Ads";
        } else {
          balanceLabel = "Saldo indisponível";
        }
      } else if (p === "meta_ads") {
        if (metaBal.available && metaBal.balance !== null) {
          remainingBalance = metaBal.balance;
          balanceLabel = metaBal.display_label || "Saldo Meta Ads";
        } else {
          balanceLabel = "Saldo indisponível";
        }
      }

      const spendStats = activeSpendDaysByPlatform[p];
      const avgDailySpend =
        spendStats && spendStats.recent7dDays > 0
          ? spendStats.recent7dSpend / spendStats.recent7dDays
          : spendStats && spendStats.days > 0
          ? info.spent / spendStats.days
          : 0;

      const estimatedDaysLeft =
        remainingBalance !== null && avgDailySpend > 0
          ? Math.max(0, Math.floor(remainingBalance / avgDailySpend))
          : null;

      if (remainingBalance !== null) {
        if (remainingBalance < 50 || (estimatedDaysLeft !== null && estimatedDaysLeft <= 1)) {
          balanceStatus = "critical";
        } else if (remainingBalance < 120 || (estimatedDaysLeft !== null && estimatedDaysLeft <= 3)) {
          balanceStatus = "low";
        } else {
          balanceStatus = "ok";
        }
      }

      return {
        platform: p,
        platform_name: platformLabels[p],
        total_spent: info.spent,
        impressions: info.imp,
        clicks: info.clk,
        conversions: info.conv,
        roas: platformRoas,
        remaining_balance: remainingBalance,
        balance_label: balanceLabel,
        balance_status: balanceStatus,
        estimated_days_left: estimatedDaysLeft,
        last_synced_at: info.lastSyncedAt,
      };
    });

    const overallRoas = totalAdSpend > 0 ? totalGrossRevenue / totalAdSpend : 0;
    const avgTicket = matchingOrdersCount > 0 ? totalGrossRevenue / matchingOrdersCount : 0;

    const timelineArray = Array.from(dailyMap.values()).sort((a, b) =>
      a.date.localeCompare(b.date),
    );

    const allHistoricalOrderSummaries = allHistoricalCompleteOrders.map((item) => item.Order);
    const monthlyHistory = getMonthlySalesHistory(allHistoricalOrderSummaries);
    const allTimeRaw = await getAllTimeProducts(
      allHistoricalCompleteOrders,
      costMapByTrayId,
      costMapBySku,
      liveTrayProductsMap,
      mktPricesMap,
    );
    const allTimeProducts = scope === "textil" ? allTimeRaw.filter(p => p.is_own_production) : allTimeRaw;

    const responsePayload: DashboardResponse = {
      period_days: days,
      start_date: startDate,
      end_date: endDate,
      scope,
      missing_costs_count: totalMissingCostsCount,
      tray_warning: trayWarning,
      tray_kpis: {
        total_orders_count: periodOrders.length,
        total_orders_revenue: trayTotalOrdersRevenue,
        products_sold_revenue: trayProductsSoldRevenue,
        average_ticket: trayAvgTicket,
        active_orders_count: trayActiveCount,
        active_orders_revenue: trayActiveRevenue,
        cancelled_orders_count: trayCancelledCount,
        cancelled_orders_revenue: trayCancelledRevenue,
      },
      kpis: {
        total_orders: matchingOrdersCount,
        gross_revenue: totalCustomerPaid > 0 ? totalCustomerPaid : totalGrossRevenue,
        shipping_cost: totalSellerShippingCost,
        third_party_shipping: totalThirdPartyShippingCost,
        items_revenue: totalItemsRevenue,
        product_cost_cmv: totalCmvCost,
        platform_commissions: totalCommissions,
        operational_profit: operationalProfit,
        operational_margin_percent:
          totalKnownCostGross > 0
            ? (operationalProfit / totalKnownCostGross) * 100
            : 0,
        total_ad_spend: totalAdSpend,
        final_net_profit: finalNetProfit,
        final_net_margin_percent:
          totalKnownCostGross > 0
            ? (finalNetProfit / totalKnownCostGross) * 100
            : 0,
        average_ticket: matchingOrdersCount > 0 ? (totalCustomerPaid > 0 ? totalCustomerPaid : totalGrossRevenue) / matchingOrdersCount : 0,
        overall_roas: overallRoas,
      },
      channels: channelsArray,
      products: productsArray,
      all_time_products: allTimeProducts,
      monthly_history: monthlyHistory,
      daily_timeline: timelineArray,
      ads: {
        total_spent: totalAdSpend,
        last_synced_at: latestAdsSyncedAt,
        by_platform: adSummaryArray,
        recent_records: recentAdRecords,
      },
      recent_orders: recentOrdersList,
    };

    return NextResponse.json(responsePayload);
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : "Erro desconhecido";
    return NextResponse.json(
      { message: "Erro ao processar métricas do dashboard.", error: errorMsg },
      { status: 500 },
    );
  }
}
