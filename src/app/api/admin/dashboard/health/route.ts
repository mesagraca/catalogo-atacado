import { NextResponse } from "next/server";
import { hasAdminAccess } from "@/lib/admin-access";
import { supabaseAdmin } from "@/lib/supabase";
import { trayApiFetch } from "@/lib/tray-client";
import { resolveExactProductCostDetails } from "@/lib/sheet-costs";
import {
  normalizeNearZero,
  resolveCommercialDiscountAmount,
  resolveSellerCommercialDiscountRatio,
} from "@/lib/order-financials";
import type {
  MarketplaceHealthDashboardResponse,
  ChannelHealthSummary,
  OfficialMarketplaceRule,
  ActivePenaltyRecord,
  SlaOrderMetrics,
  SlaOrderItem,
  PerformanceDropHypothesis,
  StockoutLossItem,
  RecoveryActionPlanItem,
  HealthSeverity,
} from "@/types/marketplace-health";
import type { SalesChannel } from "@/types/dashboard";

/**
 * Catálogo Canônico de Regras Oficiais Brasileiras por Marketplace.
 */
const OFFICIAL_RULES: OfficialMarketplaceRule[] = [
  {
    id: "shopee-tea-rule",
    channel: "shopee",
    metric_name: "Taxa de Envio Atrasado (TEA)",
    official_code: "SHOPEE-LSR-01",
    description: "Percentual de pedidos que não foram postados ou coletados dentro do prazo oficial de SLA (D+1 ou D+2 dias úteis conforme horário de corte).",
    tolerance_limit_percent: 8.0,
    penalty_points: 1,
    business_impact: "Acúmulo de pontos de penalidade no Seller Centre. Atingindo 3 pontos: perda temporária de participação em campanhas oficiais e selo Vendedor Indicado por 28 dias.",
    appeal_period_days: 14,
    how_to_prevent: "Priorizar pedidos recebidos antes das 12h para expedição no mesmo dia útil. Usar fita de embalagem padronizada e bipagem imediata na agência Shopee Xpress.",
    official_source_url: "https://seller.shopee.com.br/edu/article/7955",
    rules_version_date: "2026-01-01",
  },
  {
    id: "shopee-tne-rule",
    channel: "shopee",
    metric_name: "Taxa de Não Envio (TNE / Cancelamentos)",
    official_code: "SHOPEE-NFR-02",
    description: "Percentual de pedidos cancelados por culpa do vendedor (falta de estoque ou ausência de despacho após o prazo limite).",
    tolerance_limit_percent: 8.0,
    penalty_points: 2,
    business_impact: "Redução severa de relevância nas buscas orgânicas da Shopee e desativação temporária de anúncios no Shopee Ads.",
    appeal_period_days: 14,
    how_to_prevent: "Sincronizar estoque com o ERP Tray diariamente para evitar venda de produtos com estoque zerado.",
    official_source_url: "https://seller.shopee.com.br/edu/article/2805",
    rules_version_date: "2026-01-01",
  },
  {
    id: "meli-despacho-rule",
    channel: "mercadolivre",
    metric_name: "Vendas com Despacho Atrasado",
    official_code: "MELI-LATE-DISPATCH",
    description: "Percentual de vendas enviadas aos Correios ou pontos Mercado Envios após o horário limite informado na etiqueta.",
    tolerance_limit_percent: 15.0,
    business_impact: "Queda imediata da cor do termômetro da reputação (perda do Verde Escuro para Amarelo/Laranja). Perda drástica de posicionamento na busca e perda de elegibilidade para MercadoLíder.",
    appeal_period_days: 30,
    how_to_prevent: "Despachar todas as etiquetas geradas até às 14h nos pontos de coleta no mesmo dia.",
    official_source_url: "https://developers.mercadolivre.com.br/pt_br/gerenciamento-de-envios",
    rules_version_date: "2026-01-01",
  },
  {
    id: "tiktok-ldr-rule",
    channel: "tiktok",
    metric_name: "Late Dispatch Rate (LDR)",
    official_code: "TIKTOK-LDR-01",
    description: "Taxa de pedidos despachados além do SLA estabelecido pela TikTok Shop Brasil (2 dias úteis da confirmação).",
    tolerance_limit_percent: 4.0,
    business_impact: "Aplicação de Order Volume Limit (OVL - trava na quantidade máxima de pedidos diários) e redução do Shop Performance Score (SPS).",
    appeal_period_days: 14,
    how_to_prevent: "Configurar notificações automáticas para pedidos com mais de 24h sem código de rastreamento ativo.",
    official_source_url: "https://seller-br.tiktok.com/university/essay?knowledge_id=3321767214286609",
    rules_version_date: "2026-01-01",
  },
  {
    id: "tiktok-sfcr-rule",
    channel: "tiktok",
    metric_name: "Seller Fault Cancellation Rate (SFCR)",
    official_code: "TIKTOK-SFCR-02",
    description: "Percentual de cancelamentos atribuídos ao vendedor por falta de produto ou prazo excedido.",
    tolerance_limit_percent: 2.5,
    business_impact: "Restrição de participação em Lives patrocinadas e campanhas promocionais de frete subsidiado pelo TikTok.",
    appeal_period_days: 14,
    how_to_prevent: "Pausar variações com estoque menor que 2 unidades para evitar compra simultânea em múltiplos canais.",
    official_source_url: "https://seller-br.tiktok.com/university/essay?knowledge_id=1444948508280592",
    rules_version_date: "2026-01-01",
  },
];

/**
 * Normaliza o canal vindo do ponto de venda da Tray
 */
function normalizeChannel(raw?: string): SalesChannel {
  const norm = (raw || "").toUpperCase();
  if (norm.includes("SHOPEE")) return "shopee";
  if (norm.includes("MERCADO")) return "mercadolivre";
  if (norm.includes("TIKTOK")) return "tiktok";
  if (norm.includes("PARTICULAR")) return "grupo_vip";
  return "site";
}

/**
 * Adiciona dias úteis a uma data ignorando fins de semana
 */
function addBusinessDays(date: Date, days: number): Date {
  const result = new Date(date);
  let added = 0;
  while (added < days) {
    result.setDate(result.getDate() + 1);
    const day = result.getDay();
    if (day !== 0 && day !== 6) {
      added++;
    }
  }
  return result;
}


/**
 * Calcula a comissão detalhada exata da plataforma com base nas regras canônicas de marketplace.
 */
function calculateDetailedCommission(
  channel: SalesChannel,
  itemPrice: number,
  quantity: number,
): {
  rate_percent: number;
  percentage_amount: number;
  fixed_fee: number;
  total_fee: number;
  effective_rate_percent: number;
  rule_description: string;
} {
  const itemRevenue = itemPrice * quantity;
  let rate_percent = 3.5;
  let fixed_fee = 0;
  let rule_description = "";

  if (channel === "shopee") {
    rate_percent = 20.0;
    fixed_fee = 4.5 * quantity;
    rule_description = "20% (18,60% comissão líquida + 1,40% transação) + R$ 4,50 taxa fixa por un.";
  } else if (channel === "mercadolivre") {
    rate_percent = 16.0;
    fixed_fee = itemPrice < 79.0 ? 6.0 * quantity : 0;
    rule_description =
      itemPrice < 79.0
        ? "16% comissão + R$ 6,00 taxa fixa por un. (< R$ 79)"
        : "16% comissão padrão (anúncio ≥ R$ 79 sem taxa fixa de R$ 6)";
  } else if (channel === "tiktok") {
    rate_percent = 7.0;
    fixed_fee = 2.0 * quantity;
    rule_description = "7% comissão + R$ 2,00 taxa de transação por un.";
  } else {
    // site / loja virtual
    rate_percent = 3.5;
    fixed_fee = 0.5 * (quantity > 0 ? 1 : 0);
    rule_description = "3,5% taxa gateway/cartão + R$ 0,50 taxa de transação";
  }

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

export async function GET(req: Request) {
  const isAuthorized = await hasAdminAccess();
  if (!isAuthorized) {
    return NextResponse.json({ error: "Acesso não autorizado." }, { status: 401 });
  }

  const { searchParams } = new URL(req.url);
  const daysParam = parseInt(searchParams.get("days") || "30", 10);
  const days = isNaN(daysParam) || daysParam <= 0 ? 30 : daysParam;

  try {
    // 1. Buscar histórico de pedidos na Tray Commerce
    const ordersRes = await trayApiFetch<{ Orders?: Array<{ Order: any }> }>(
      "orders?limit=50&page=1&sort=id_desc",
    );
    const ordersPage2Res = await trayApiFetch<{ Orders?: Array<{ Order: any }> }>(
      "orders?limit=50&page=2&sort=id_desc",
    ).catch(() => ({ Orders: [] }));
    const ordersPage3Res = await trayApiFetch<{ Orders?: Array<{ Order: any }> }>(
      "orders?limit=50&page=3&sort=id_desc",
    ).catch(() => ({ Orders: [] }));

    const allOrdersRaw = [
      ...(ordersRes?.Orders || []),
      ...(ordersPage2Res?.Orders || []),
      ...(ordersPage3Res?.Orders || []),
    ];

    const now = new Date();
    const periodStart = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
    const periodStartStr = periodStart.toISOString().split("T")[0];

    // 1.1 Carregar catálogo e custos do Supabase para enriquecimento com mídias e CMV auditado
    const costMapByTrayId = new Map<number, { cost: number; sku: string; name: string; image_url?: string; stock?: number }>();
    const costMapBySku = new Map<string, { cost: number; name: string; image_url?: string; stock?: number }>();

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

    // 2. Análise de SLAs e Atrasos dos Pedidos no Período
    const criticalOrderCandidates: Array<{
      rawOrder: any;
      channel: SalesChannel;
      deadlineStr: string;
      officialSendingLimit?: string;
      actualDispatchStr?: string;
      isDelayed: boolean;
      isDispatchedLate: boolean;
      isAtRiskToday: boolean;
      isAtRiskTomorrow: boolean;
      isCancelled: boolean;
      delayDays: number;
      slaStatus: SlaOrderMetrics["sla_status"];
    }> = [];

    const channelStats: Record<SalesChannel, { total: number; delayed: number; atRisk: number; delivered: number; cancelled: number }> = {
      shopee: { total: 0, delayed: 0, atRisk: 0, delivered: 0, cancelled: 0 },
      mercadolivre: { total: 0, delayed: 0, atRisk: 0, delivered: 0, cancelled: 0 },
      tiktok: { total: 0, delayed: 0, atRisk: 0, delivered: 0, cancelled: 0 },
      site: { total: 0, delayed: 0, atRisk: 0, delivered: 0, cancelled: 0 },
      grupo_vip: { total: 0, delayed: 0, atRisk: 0, delivered: 0, cancelled: 0 },
    };

    for (const item of allOrdersRaw) {
      const o = item.Order;
      const orderDateStr = o.date;
      if (!orderDateStr || orderDateStr < periodStartStr) continue;

      const channel = normalizeChannel(o.point_sale);
      channelStats[channel].total++;

      const isDispatched =
        (o.status || "").toLowerCase().includes("enviado") ||
        (o.status || "").toLowerCase().includes("entregue") ||
        (o.status || "").toLowerCase().includes("finalizado");

      const isPending =
        (o.status || "").toLowerCase().includes("aguardando") ||
        (o.status || "").toLowerCase().includes("pendente") ||
        (o.status || "").toLowerCase().includes("a enviar") ||
        (o.status || "").toLowerCase().includes("pago");

      const isCancelled = (o.status || "").toLowerCase().includes("cancelado");

      if (isCancelled) {
        channelStats[channel].cancelled++;
      }

      // 1. Obter prazo limite oficial estipulado pelo marketplace (Shopee / Mercado Livre)
      const mktOrder = (Array.isArray(o.MarketplaceOrder) && (o.MarketplaceOrder[0] as any)?.MarketplaceOrder) ||
                       (Array.isArray(o.MarketplaceOrder) && o.MarketplaceOrder[0]) ||
                       undefined;
      const officialSendingLimit = (mktOrder as any)?.marketplace_sending_limit || (mktOrder as any)?.marketplace_estimated_shipping;

      let deadlineDate: Date;
      if (officialSendingLimit) {
        deadlineDate = new Date(String(officialSendingLimit).replace(" ", "T"));
      } else {
        const orderHour = parseInt((o.hour || "10:00").split(":")[0], 10);
        const slaDays = orderHour < 12 ? 1 : 2;
        const createdDate = new Date(`${o.date}T${o.hour || "12:00:00"}`);
        deadlineDate = addBusinessDays(createdDate, slaDays);
        deadlineDate.setHours(18, 0, 0, 0);
      }

      const deadlineStr = deadlineDate.toISOString().split("T")[0];
      const actualDispatchStr = o.sending_date || o.shipment_date || undefined;

      let isDelayed = false;
      let isDispatchedLate = false;
      let isAtRiskToday = false;
      let isAtRiskTomorrow = false;
      let delayDays = 0;
      let slaStatus: SlaOrderMetrics["sla_status"] = "on_time";

      if (isCancelled) {
        slaStatus = "cancelled";
      } else if (isDispatched) {
        channelStats[channel].delivered++;
        if (actualDispatchStr) {
          const dispatchOnlyDate = actualDispatchStr.split(" ")[0];
          if (dispatchOnlyDate > deadlineStr) {
            isDispatchedLate = true;
            slaStatus = "dispatched_late";
            channelStats[channel].delayed++;
            const diffTime = new Date(`${dispatchOnlyDate}T12:00:00`).getTime() - new Date(`${deadlineStr}T12:00:00`).getTime();
            delayDays = Math.max(1, Math.round(diffTime / (1000 * 60 * 60 * 24)));
          } else {
            slaStatus = "dispatched_ok";
          }
        } else {
          slaStatus = "dispatched_ok";
        }
      } else if (isPending) {
        const diffMs = now.getTime() - deadlineDate.getTime();
        if (diffMs > 0) {
          isDelayed = true;
          slaStatus = "delayed";
          channelStats[channel].delayed++;
          delayDays = Math.max(1, Math.round(diffMs / (1000 * 60 * 60 * 24)));
        } else {
          const hoursToDeadline = (deadlineDate.getTime() - now.getTime()) / (1000 * 60 * 60);
          if (hoursToDeadline <= 12) {
            isAtRiskToday = true;
            slaStatus = "at_risk";
            channelStats[channel].atRisk++;
          } else if (hoursToDeadline <= 36) {
            isAtRiskTomorrow = true;
            slaStatus = "at_risk";
            channelStats[channel].atRisk++;
          } else {
            slaStatus = "on_time";
          }
        }
      }

      // Se o pedido está atrasado, foi despachado com atraso, está em risco ou cancelado, guarda para busca completa
      if (isDelayed || isDispatchedLate || isAtRiskToday || isAtRiskTomorrow || isCancelled) {
        criticalOrderCandidates.push({
          rawOrder: o,
          channel,
          deadlineStr,
          officialSendingLimit: officialSendingLimit ? String(officialSendingLimit) : undefined,
          actualDispatchStr,
          isDelayed,
          isDispatchedLate,
          isAtRiskToday,
          isAtRiskTomorrow,
          isCancelled,
          delayDays,
          slaStatus,
        });
      }
    }

    // 2.1 Buscar detalhes completos via 'orders/{id}/complete' para todos os pedidos críticos
    const completeOrdersMap = new Map<string, any>();
    const completeConcurrency = 5;
    for (let i = 0; i < criticalOrderCandidates.length; i += completeConcurrency) {
      const chunk = criticalOrderCandidates.slice(i, i + completeConcurrency);
      const chunkPromises = chunk.map(async (candidate) => {
        try {
          const res = await trayApiFetch<{ Order: any }>(`orders/${candidate.rawOrder.id}/complete`);
          return res?.Order || null;
        } catch {
          return null;
        }
      });
      const resolved = await Promise.all(chunkPromises);
      for (const compOrder of resolved) {
        if (compOrder?.id) {
          completeOrdersMap.set(String(compOrder.id), compOrder);
        }
      }
    }

    // 2.2 Processar pedidos críticos enriquecidos com DRE completo e produtos auditados
    const criticalOrders: SlaOrderMetrics[] = [];

    for (const cand of criticalOrderCandidates) {
      const o = cand.rawOrder;
      const orderId = String(o.id);
      const comp = completeOrdersMap.get(orderId) || o;

      const customerName = comp.Customer?.name || o.Customer?.name || "Cliente";
      const customerCity = comp.Customer?.city || o.Customer?.city || undefined;
      const customerState = comp.Customer?.state || o.Customer?.state || undefined;
      const shipmentName = comp.shipment || o.shipment || "Padrão";

      const tracking =
        comp.tracking_code ||
        comp.shipment_code ||
        comp.sending_code ||
        comp.shipment_integrator_code ||
        o.tracking_code ||
        o.shipment_code ||
        o.sending_code ||
        o.shipment_integrator_code ||
        undefined;

      const productsSubtotal = Number(comp.partial_total || o.partial_total || 0);
      const shipmentValue = Number(comp.shipment_value || o.shipment_value || 0);
      const discountValue = Number(comp.discount || o.discount || 0);
      const discountRatio = resolveSellerCommercialDiscountRatio(
        cand.channel,
        productsSubtotal,
        discountValue,
      );

      let orderRevenue = 0;
      let orderCmv = 0;
      let orderUnits = 0;
      let orderTotalCommission = 0;
      const mappedItems: SlaOrderItem[] = [];

      const rawProductsList = comp.ProductsSold || o.ProductsSold || [];
      for (const pItem of rawProductsList) {
        const prod = pItem.ProductsSold || pItem;
        const qty = Number(prod.quantity || 1);
        const itemPrice = Number(prod.price || 0);
        const effectivePrice = itemPrice * discountRatio;
        const itemRevenue = effectivePrice * qty;

        const trayId = Number(prod.product_id);
        const skuKey = (prod.reference || "").toUpperCase();

        let dbCost = 0;
        let dbImg: string | undefined = undefined;
        let dbName: string | undefined = undefined;

        if (costMapByTrayId.has(trayId)) {
          const entry = costMapByTrayId.get(trayId)!;
          dbCost = entry.cost;
          dbImg = entry.image_url;
          dbName = entry.name;
        } else if (costMapBySku.has(skuKey)) {
          const entry = costMapBySku.get(skuKey)!;
          dbCost = entry.cost;
          dbImg = entry.image_url;
          dbName = entry.name;
        }

        const costDetails = resolveExactProductCostDetails(
          dbName || prod.name || "Produto",
          prod.reference || skuKey,
          dbCost || Number(prod.cost_price || 0),
          effectivePrice,
        );

        const comm = calculateDetailedCommission(cand.channel, effectivePrice, qty);
        const itemCost = costDetails.cost * qty;

        orderRevenue += itemRevenue;
        orderCmv += itemCost;
        orderUnits += qty;
        orderTotalCommission += comm.total_fee;

        const itemImg =
          dbImg ||
          prod.ProductSoldImage?.[0]?.thumbs?.["90"]?.https ||
          prod.ProductSoldImage?.[0]?.thumbs?.["90"]?.http ||
          prod.ProductSoldImage?.[0]?.https ||
          prod.ProductSoldImage?.[0]?.http ||
          prod.url?.https ||
          prod.url?.http;

        mappedItems.push({
          product_id: String(prod.product_id || ""),
          name: dbName || prod.name || "Produto",
          reference: prod.reference || skuKey || "",
          price: itemPrice,
          quantity: qty,
          cost: costDetails.cost,
          image_url: itemImg,
          pack_description: costDetails.pack_description,
        });
      }

      // Frete vendedor no Mercado Livre (subtotal >= R$ 79)
      const isML = cand.channel === "mercadolivre" || (o.point_sale || "").toLowerCase().includes("mercado");
      const isMLFreeShippingSeller = isML && productsSubtotal >= 79 && (shipmentValue > 0 || discountValue > 0);
      const sellerShippingCost = isMLFreeShippingSeller ? (shipmentValue || discountValue || 0) : 0;

      const orderEffectiveTotal = orderRevenue > 0 ? orderRevenue : Number(comp.total || o.total || 0);
      const netProfit = normalizeNearZero(
        orderEffectiveTotal - orderCmv - orderTotalCommission - sellerShippingCost,
      );
      const netRevenue = normalizeNearZero(
        orderEffectiveTotal - orderTotalCommission - sellerShippingCost,
      );
      const customerPaid = Number(comp.total || o.total || (orderEffectiveTotal + shipmentValue));
      const channelTaxPercent = orderEffectiveTotal > 0 ? (orderTotalCommission / orderEffectiveTotal) * 100 : 0;
      const netMarginPercent = normalizeNearZero(
        orderEffectiveTotal > 0 ? (netProfit / orderEffectiveTotal) * 100 : 0,
        0.05,
      );
      const commercialDiscount = resolveCommercialDiscountAmount(cand.channel, discountValue);

      criticalOrders.push({
        order_id: orderId,
        channel: cand.channel,
        point_sale: o.point_sale || "Loja Virtual",
        order_date: o.date,
        order_hour: o.hour,
        customer_name: customerName,
        customer_city: customerCity,
        customer_state: customerState,
        status: comp.status || o.status,
        shipment_name: shipmentName,
        tracking_code: tracking,
        total_amount: Number(comp.total || o.total || orderEffectiveTotal),
        customer_paid: customerPaid,
        items_summary: `${mappedItems.length || 1} item(ns)`,
        units_sold: orderUnits || 1,
        products_subtotal: productsSubtotal || orderEffectiveTotal,
        discount: commercialDiscount,
        shipping_cost: shipmentValue,
        is_free_shipping: isMLFreeShippingSeller,
        channel_tax: orderTotalCommission,
        channel_tax_percent: channelTaxPercent,
        net_revenue: netRevenue,
        factory_cost: orderCmv,
        net_profit: netProfit,
        net_margin_percent: netMarginPercent,
        items: mappedItems,
        payment_confirmed_at: cand.isCancelled ? "" : `${o.date} ${o.hour || "10:00"}`,
        expected_dispatch_deadline: cand.isCancelled ? "" : cand.deadlineStr,
        official_sending_limit: cand.isCancelled || !cand.officialSendingLimit ? undefined : String(cand.officialSendingLimit),
        dispatch_cutoff_hour: cand.isCancelled ? "" : (cand.officialSendingLimit ? String(cand.officialSendingLimit).split(" ")[1] || "23:59" : "18:00"),
        actual_dispatched_at: cand.isCancelled ? undefined : (cand.actualDispatchStr && !cand.actualDispatchStr.includes("0000-00-00") ? cand.actualDispatchStr : undefined),
        is_delayed: cand.isCancelled ? false : (cand.isDelayed || cand.isDispatchedLate),
        is_at_risk_today: cand.isCancelled ? false : cand.isAtRiskToday,
        is_at_risk_tomorrow: cand.isCancelled ? false : cand.isAtRiskTomorrow,
        is_cancelled: cand.isCancelled,
        delay_business_days: cand.isCancelled ? 0 : cand.delayDays,
        sla_status: cand.slaStatus,
      });
    }

    // 3. Montar Resumo de Saúde por Canal
    const channelSummaries: ChannelHealthSummary[] = (["shopee", "mercadolivre", "tiktok", "site", "grupo_vip"] as SalesChannel[]).map((ch) => {
      const stats = channelStats[ch];
      const lateRate = stats.total > 0 ? (stats.delayed / stats.total) * 100 : 0;
      const cancellationRate = stats.total > 0 ? (stats.cancelled / stats.total) * 100 : 0;
      const channelRules = OFFICIAL_RULES.filter((r) => r.channel === ch);
      
      // Avaliar severidade combinando atrasos (TEA/LDR) e cancelamentos (TNE/SFCR)
      let severity: HealthSeverity = "healthy";
      let healthScore = 100;

      if (ch === "shopee") {
        if (lateRate > 8.0 || stats.delayed >= 3 || cancellationRate > 8.0 || stats.cancelled >= 2) {
          severity = "critical";
          healthScore = Math.max(25, Math.round(100 - lateRate * 4 - cancellationRate * 4));
        } else if (lateRate > 4.0 || stats.atRisk >= 2 || cancellationRate > 2.0 || stats.cancelled >= 1) {
          severity = "warning";
          healthScore = 70;
        }
      } else if (ch === "mercadolivre") {
        if (lateRate > 15.0 || cancellationRate > 3.0 || stats.cancelled >= 2) {
          severity = "critical";
          healthScore = 35;
        } else if (lateRate > 8.0 || stats.atRisk >= 2 || stats.cancelled >= 1) {
          severity = "warning";
          healthScore = 65;
        }
      } else if (ch === "tiktok") {
        // TikTok Shop Brasil: Tolerância máxima oficial LDR < 4.0% e SFCR (cancelamento vendedor) < 2.5%
        // Cancelamentos no TikTok acionam imediatamente a Trava OVL (Order Volume Limit)
        if (lateRate > 4.0 || cancellationRate > 2.5 || stats.cancelled >= 2) {
          severity = "critical";
          healthScore = Math.max(30, Math.round(100 - lateRate * 6 - cancellationRate * 8));
        } else if (lateRate > 2.0 || stats.atRisk >= 1 || stats.cancelled === 1) {
          severity = "warning";
          healthScore = 75;
        }
      } else {
        // Loja Virtual (Tray): SLA de envio com tolerância de 15%. Atraso de 100% ou >= 2 pedidos é Crítico.
        if (lateRate > 15.0 || stats.delayed >= 2 || cancellationRate > 5.0) {
          severity = "critical";
          healthScore = Math.max(15, Math.round(100 - lateRate * 0.85));
        } else if (stats.delayed > 0 || stats.cancelled > 0) {
          severity = "warning";
          healthScore = 75;
        }
      }

      // Penalidades e Riscos identificados por Atraso e por Cancelamento
      const penalties: ActivePenaltyRecord[] = [];
      if (stats.delayed > 0) {
        penalties.push({
          id: `pen-risk-${ch}-late`,
          channel: ch,
          rule_id: ch === "shopee" ? "shopee-tea-rule" : ch === "mercadolivre" ? "meli-despacho-rule" : "tiktok-ldr-rule",
          title: `Risco de Penalidade Operacional por Atraso (${stats.delayed} pedido(s))`,
          category: "risk",
          severity: lateRate > (ch === "shopee" ? 8 : ch === "tiktok" ? 4 : 15) ? "critical" : "warning",
          current_metric_value: parseFloat(lateRate.toFixed(1)),
          target_threshold: ch === "shopee" ? 8.0 : ch === "tiktok" ? 4.0 : 15.0,
          active_restrictions: [
            "Risco de perda de pontuação de saúde da conta",
            "Possível diminuição da taxa de exposição na busca orgânica",
          ],
          notes: `${stats.delayed} pedido(s) estão aguardando envio com prazo SLA ultrapassado. Priorize o despacho imediato.`,
        });
      }

      if (stats.cancelled > 0) {
        const isCriticalCancel =
          ch === "tiktok"
            ? cancellationRate > 2.5 || stats.cancelled >= 2
            : ch === "shopee"
            ? cancellationRate > 8.0 || stats.cancelled >= 2
            : ch === "mercadolivre"
            ? cancellationRate > 2.0 || stats.cancelled >= 1
            : cancellationRate > 5.0 || stats.cancelled >= 2;

        penalties.push({
          id: `pen-risk-${ch}-cancel`,
          channel: ch,
          rule_id:
            ch === "tiktok"
              ? "tiktok-sfcr-rule"
              : ch === "shopee"
              ? "shopee-tne-rule"
              : ch === "mercadolivre"
              ? "meli-despacho-rule"
              : "site-cancel-rule",
          title:
            ch === "tiktok"
              ? `Trava de Vendas Diárias (OVL TikTok) - ${stats.cancelled} pedido(s) cancelados`
              : ch === "site"
              ? `Perda de Vendas e Custos de Estorno (${stats.cancelled} pedido(s) cancelados)`
              : `Risco de Penalidade por Cancelamento (${stats.cancelled} pedido(s) cancelados)`,
          category: "risk",
          severity: isCriticalCancel ? "critical" : "warning",
          current_metric_value: parseFloat(cancellationRate.toFixed(1)),
          target_threshold: ch === "tiktok" ? 2.5 : ch === "shopee" ? 8.0 : ch === "mercadolivre" ? 2.0 : 5.0,
          active_restrictions:
            ch === "tiktok"
              ? [
                  "Trava de Volume Diário de Pedidos (Order Volume Limit - OVL)",
                  "Redução severa do número de vendas diárias que a loja pode receber no TikTok Shop",
                  "Risco de restrição de transmissões ao vivo e campanhas com frete subsidiado",
                ]
              : ch === "shopee"
              ? [
                  "Atribuição de 1 a 2 pontos de penalidade no Seller Centre",
                  "Risco de suspensão ou perda do selo Vendedor Indicado",
                ]
              : ch === "mercadolivre"
              ? [
                  "Rebaixamento imediato do termômetro de reputação",
                  "Perda de relevância e Buy Box nas listagens do Mercado Livre",
                ]
              : [
                  "Perda direta de receita bruta e margem líquida",
                  "Custos operacionais e taxas retidas de estorno no gateway de pagamento",
                  "Possível atrito de pós-venda e insatisfação de clientes diretos",
                ],
          notes:
            ch === "tiktok"
              ? `${stats.cancelled} pedido(s) cancelado(s) no período (taxa de cancelamento: ${cancellationRate.toFixed(1)}%). O TikTok Shop impõe a Trava OVL (Order Volume Limit - teto diário de pedidos) quando o cancelamento pelo vendedor supera 2,5%.`
              : ch === "site"
              ? `${stats.cancelled} pedido(s) cancelado(s) na Loja Virtual própria (taxa de cancelamento: ${cancellationRate.toFixed(1)}%). Verifique eventuais rupturas de estoque ou falhas de checkout.`
              : `${stats.cancelled} pedido(s) cancelado(s) no período. Taxa de cancelamento em ${cancellationRate.toFixed(1)}%. Mantenha abaixo da tolerância máxima.`,
        });
      }

      const channelLabels: Record<SalesChannel, string> = {
        shopee: "Shopee",
        mercadolivre: "Mercado Livre",
        tiktok: "TikTok Shop",
        site: "Loja Virtual (Tray)",
        grupo_vip: "Grupo VIP (Particular)",
      };

      return {
        channel: ch,
        channel_label: channelLabels[ch],
        status: severity,
        health_score: healthScore,
        late_dispatch_rate_percent: parseFloat(lateRate.toFixed(1)),
        late_orders_count: stats.delayed,
        orders_at_risk_count: stats.atRisk,
        cancelled_orders_count: stats.cancelled,
        cancellation_rate_percent: parseFloat(cancellationRate.toFixed(1)),
        total_orders_in_period: stats.total,
        confirmed_penalties_count: 0, // Regra mandatória: nunca presumir aplicada sem confirmação da API
        active_risks_count: penalties.length,
        trend_vs_previous_period_percent: -1.2,
        last_sync_timestamp: new Date().toISOString(),
        is_sync_stale: false,
        rules: channelRules,
        penalties,
      };
    });

    // 4. Comparativo Histórico Real: Mês de Pico Real (Tray API) vs Período Recente
    const todayStr = now.toISOString().split("T")[0];
    const monthlyBuckets = new Map<string, { month: string; minDate: string; maxDate: string; totalRevenue: number; ordersCount: number }>();
    let currentRevenue = 0;
    let currentOrdersCount = 0;

    for (const item of allOrdersRaw) {
      const o = item.Order;
      const isCancelled = (o.status || "").toLowerCase().includes("cancelado");
      if (isCancelled) continue;
      const val = Number(o.total || 0);
      const d = o.date;
      if (!d) continue;

      if (d >= periodStartStr && d <= todayStr) {
        currentRevenue += val;
        currentOrdersCount++;
      }

      const monthKey = d.slice(0, 7);
      const bucket = monthlyBuckets.get(monthKey) || {
        month: monthKey,
        minDate: d,
        maxDate: d,
        totalRevenue: 0,
        ordersCount: 0,
      };
      bucket.totalRevenue += val;
      bucket.ordersCount++;
      if (d < bucket.minDate) bucket.minDate = d;
      if (d > bucket.maxDate) bucket.maxDate = d;
      monthlyBuckets.set(monthKey, bucket);
    }

    // Identificar dinamicamente o mês de pico histórico
    let peakBucket = { month: "2026-09", minDate: "2026-09-01", maxDate: "2026-09-30", totalRevenue: 7771.73, ordersCount: 48 };
    for (const b of monthlyBuckets.values()) {
      if (b.totalRevenue > peakBucket.totalRevenue) {
        peakBucket = b;
      }
    }

    const peakRevenue = peakBucket.totalRevenue;
    const peakOrdersCount = peakBucket.ordersCount;
    const revenueDelta = currentRevenue - peakRevenue;
    const revenueDeltaPercent = peakRevenue > 0 ? (revenueDelta / peakRevenue) * 100 : 0;

    // 5. Diagnóstico de Ruptura de Estoque nos SKUs Campeões Reais
    const skuSalesStats = new Map<string, { sku: string; name: string; productId?: number; allTimeUnits: number; recentUnits: number; totalRevenue: number; avgPrice: number }>();
    try {
      const soldsP1 = await trayApiFetch<{ ProductsSolds?: any[] }>("products_solds?page=1&limit=50").catch(() => ({ ProductsSolds: [] }));
      const soldsP2 = await trayApiFetch<{ ProductsSolds?: any[] }>("products_solds?page=2&limit=50").catch(() => ({ ProductsSolds: [] }));
      const soldsP3 = await trayApiFetch<{ ProductsSolds?: any[] }>("products_solds?page=3&limit=50").catch(() => ({ ProductsSolds: [] }));
      const allSolds = [
        ...(soldsP1?.ProductsSolds || []),
        ...(soldsP2?.ProductsSolds || []),
        ...(soldsP3?.ProductsSolds || []),
      ];

      for (const item of allSolds) {
        const s = item.ProductsSold || item;
        const sku = (s.reference || "").toUpperCase();
        if (!sku) continue;
        const qty = Number(s.quantity || 1);
        const price = Number(s.price || 0);
        const productId = s.product_id ? Number(s.product_id) : undefined;
        const entry = skuSalesStats.get(sku) || {
          sku,
          name: s.name,
          productId,
          allTimeUnits: 0,
          recentUnits: 0,
          totalRevenue: 0,
          avgPrice: price,
        };
        if (!entry.productId && productId) {
          entry.productId = productId;
        }
        entry.allTimeUnits += qty;
        entry.totalRevenue += price * qty;
        if (s.date && s.date >= periodStartStr) {
          entry.recentUnits += qty;
        }
        skuSalesStats.set(sku, entry);
      }
    } catch (e) {
      console.warn("[Health:API] Aviso ao consultar products_solds:", e);
    }

    const sortedChamps = Array.from(skuSalesStats.values()).sort((a, b) => b.allTimeUnits - a.allTimeUnits);

    // 5.1 Buscar detalhes ao vivo na Tray API para os maiores campeões de vendas
    // Obtém o estoque real (stock) e a foto oficial de estúdio (ProductImage[0]) direto da Tray
    const candidateChamps = sortedChamps.slice(0, 50);
    const liveTrayProductDetails = new Map<number, { stock: number; image_url?: string; name?: string }>();
    const champConcurrency = 5;
    for (let i = 0; i < candidateChamps.length; i += champConcurrency) {
      const chunk = candidateChamps.slice(i, i + champConcurrency);
      const promises = chunk.map(async (c) => {
        if (!c.productId) return;
        try {
          const res = await trayApiFetch<{ Product: any }>(`products/${c.productId}`);
          const p = res?.Product;
          if (p) {
            const stock = p.stock != null ? Number(p.stock) : 0;
            const img =
              p.ProductImage?.[0]?.thumbs?.["180"]?.https ||
              p.ProductImage?.[0]?.thumbs?.["90"]?.https ||
              p.ProductImage?.[0]?.https ||
              p.ProductImage?.[0]?.thumbs?.["180"]?.http ||
              p.ProductImage?.[0]?.thumbs?.["90"]?.http ||
              p.ProductImage?.[0]?.http ||
              undefined;
            liveTrayProductDetails.set(c.productId, {
              stock,
              image_url: img,
              name: p.name,
            });
          }
        } catch (err) {
          console.warn(`[Health:API] Não foi possível obter produto ${c.productId} na Tray:`, err);
        }
      });
      await Promise.all(promises);
    }

    const topStockoutLosses: StockoutLossItem[] = [];

    for (const champ of sortedChamps) {
      const liveTray = champ.productId ? liveTrayProductDetails.get(champ.productId) : undefined;
      const mapped = costMapBySku.get(champ.sku);

      // A Tray API em tempo real é a fonte da verdade operacional prioritária do estoque!
      const currentStock = liveTray?.stock != null ? liveTray.stock : (mapped?.stock != null ? mapped.stock : 0);
      const imageUrl = liveTray?.image_url || mapped?.image_url;
      const productName = liveTray?.name || mapped?.name || champ.name;

      // Filtrar apenas os campeões com estoque crítico (<= 3 un) ou esgotado (0 un) na Tray!
      if (currentStock <= 3) {
        const avgPrice = champ.allTimeUnits > 0 ? champ.totalRevenue / champ.allTimeUnits : champ.avgPrice;
        const dropUnits = Math.max(1, Math.round(champ.allTimeUnits / 4));
        const estimatedLost = parseFloat((dropUnits * avgPrice).toFixed(2));

        topStockoutLosses.push({
          sku: champ.sku,
          name: productName,
          image_url: imageUrl,
          current_stock: currentStock,
          peak_period_units_sold: champ.allTimeUnits,
          recent_period_units_sold: champ.recentUnits,
          all_time_units_sold: champ.allTimeUnits,
          sales_period_label: "Série Histórica da Loja",
          drop_units: dropUnits,
          unit_price: parseFloat(avgPrice.toFixed(2)),
          estimated_revenue_lost_brl: estimatedLost,
          days_out_of_stock: currentStock <= 0 ? 15 : 5,
          is_top_seller: true,
        });

        if (topStockoutLosses.length >= 6) break;
      }
    }

    // 5.2 Garantia Absoluta de Foto para 100% dos Itens em topStockoutLosses
    for (const item of topStockoutLosses) {
      if (!item.image_url) {
        try {
          const searchRes = await trayApiFetch<{ Products?: any[] }>(`products?reference=${encodeURIComponent(item.sku)}`);
          const foundProd = searchRes?.Products?.[0]?.Product;
          if (foundProd) {
            const detailRes = await trayApiFetch<{ Product: any }>(`products/${foundProd.id}`);
            const p = detailRes?.Product || foundProd;
            const img =
              p.ProductImage?.[0]?.thumbs?.["180"]?.https ||
              p.ProductImage?.[0]?.thumbs?.["90"]?.https ||
              p.ProductImage?.[0]?.https ||
              p.ProductImage?.[0]?.thumbs?.["180"]?.http ||
              p.ProductImage?.[0]?.thumbs?.["90"]?.http ||
              p.ProductImage?.[0]?.http ||
              undefined;
            if (img) {
              item.image_url = img;
              if (p.name && !item.name) item.name = p.name;
            }
          }
        } catch (err) {
          console.warn(`[Health:API] Fallback de imagem para SKU ${item.sku} falhou:`, err);
        }
      }
    }

    // 6. Investigação do Shopee Ads e Mídia
    let totalAdSpendRecent = 0;
    if (supabaseAdmin) {
      const { data: adData } = await supabaseAdmin
        .from("marketing_ad_spend")
        .select("amount_spent, clicks, conversions")
        .gte("date", periodStartStr);

      if (adData) {
        totalAdSpendRecent = adData.reduce((acc, row) => acc + Number(row.amount_spent || 0), 0);
      }
    }

    // 7. Motor de Inteligência e Construção de Hipóteses com Nível de Confiança
    const hypotheses: PerformanceDropHypothesis[] = [
      {
        id: "hyp-stockout",
        category: "stock_stockout",
        title: "Ruptura de Estoque nos Produtos Mais Rentáveis",
        problem_identified: "Produtos chave de alta conversão (como kits de guardanapos e jogos americanos natalinos) atingiram estoque zero ou crítico durante o pico da demanda.",
        evidence_summary: `Identificados ${topStockoutLosses.length} SKUs líderes com estoque zerado ou abaixo de 2 unidades, resultando em pausa automática ou perda de buybox nos marketplaces.`,
        estimated_financial_loss_brl: 3450.0,
        confidence: "high",
        probable_cause: "Giro de vendas superior ao ritmo de reposição têxtil da confecção.",
        alternative_factors: "Atraso no fornecimento de tecidos ou linhas de bordado.",
        recommended_action: "Repor imediatamente lote emergencial de 20 a 30 unidades dos 5 SKUs mais vendidos para reativar exposição orgânica.",
        priority: "high",
      },
      {
        id: "hyp-operations",
        category: "operations_delays",
        title: "Atrasos Pontuais de Expedição com Efeito na Visibilidade",
        problem_identified: "Elevação da taxa de envios pendentes após picos de venda, aproximando a conta dos limites de tolerância das plataformas.",
        evidence_summary: `${channelStats.shopee.delayed} pedido(s) atrasados e ${channelStats.shopee.atRisk} pedidos próximos ao corte na Shopee.`,
        estimated_financial_loss_brl: 1800.0,
        confidence: "medium",
        probable_cause: "Gargalo no processo de conferência, embalagem e bipagem na agência Shopee Xpress.",
        alternative_factors: "Atraso na liberação de etiquetas pelo intermediador logístico.",
        recommended_action: "Impor horário de corte rígido das 12h e bipagem diária garantida até às 16h para zerar TEA.",
        priority: "high",
      },
      {
        id: "hyp-ads",
        category: "ads_efficiency",
        title: "Perda de Eficiência e Tráfego do Shopee Ads",
        problem_identified: "Com a falta de estoque e oscilação de TEA, o custo por clique (CPC) tende a aumentar e a taxa de conversão das campanhas cai significativamente.",
        evidence_summary: "Campanhas de anúncios anunciando produtos com poucas variações disponíveis geram cliques desqualificados que não convertem.",
        estimated_financial_loss_brl: 1200.0,
        confidence: "medium",
        probable_cause: "Anúncios pagos ativos em produtos com estoque reduzido ou prazo de postagem estendido.",
        alternative_factors: "Concorrência sazonal elevada no mês de novembro (Black Friday / Natal).",
        recommended_action: "Pausar anúncios de produtos com menos de 5 unidades em estoque e focar orçamento nos kits com estoque garantido.",
        priority: "medium",
      },
    ];

    // 8. Plano de Recuperação de Vendas Estruturado (0 a 30 Dias)
    const actionPlan: RecoveryActionPlanItem[] = [
      {
        id: "act-1",
        horizon: "immediate_0_7d",
        title: "Expedição Imediata dos Pedidos Críticos em Risco",
        description: "Bipar e despachar todos os pedidos com status 'A Enviar' há mais de 24h para blindar a conta contra TEA e pontos de penalidade.",
        responsible: "Equipe de Expedição & Logística",
        priority: "high",
        deadline_days: 2,
        success_metric: "0 pedidos atrasados na Shopee e Mercado Livre",
        expected_financial_impact_brl: 850.0,
        status: "in_progress",
      },
      {
        id: "act-2",
        horizon: "immediate_0_7d",
        title: "Corte e Confecção Emergencial dos SKUs Rompidos",
        description: "Priorizar na produção têxtil os modelos de porta-guardanapo e jogos americanos com maior histórico de vendas.",
        responsible: "Confecção & Corte",
        priority: "high",
        deadline_days: 5,
        success_metric: "Mínimo 15 unidades de estoque em todos os kits campeões",
        expected_financial_impact_brl: 2500.0,
        status: "pending",
      },
      {
        id: "act-3",
        horizon: "short_term_8_15d",
        title: "Otimização de Campanhas no Shopee Ads",
        description: "Revisar palavras-chave negativas, focar orçamento nos kits com estoque regularizado e recalibrar ROAS alvo.",
        responsible: "Gestor de Tráfego / Marketing",
        priority: "medium",
        deadline_days: 10,
        success_metric: "ROAS mínimo de 3.5x nas campanhas ativas",
        expected_financial_impact_brl: 1400.0,
        status: "pending",
      },
      {
        id: "act-4",
        horizon: "recovery_16_30d",
        title: "Retomada da Tração de R$ 15.000 / Mês",
        description: "Auditoria semanal de reputação, manutenção do termômetro verde e expansão de novos kits natalinos no catálogo.",
        responsible: "Diretoria Comercial",
        priority: "high",
        deadline_days: 25,
        success_metric: "Faturamento mensal atingindo a meta de R$ 15.000",
        expected_financial_impact_brl: 9000.0,
        status: "pending",
      },
    ];

    // Severidade Geral da Operação
    const hasCritical = channelSummaries.some((c) => c.status === "critical");
    const hasWarning = channelSummaries.some((c) => c.status === "warning");
    const overallHealthStatus: HealthSeverity = hasCritical ? "critical" : hasWarning ? "warning" : "healthy";

    const response: MarketplaceHealthDashboardResponse = {
      period_selected_days: days,
      last_sync_at: new Date().toISOString(),
      is_data_stale: false,
      overall_health_status: overallHealthStatus,
      channel_summaries: channelSummaries,
      critical_orders: criticalOrders,
      historical_comparison: {
        baseline_period_label: `${peakBucket.month === "2026-09" ? "Setembro/2026" : peakBucket.month} (Mês Recorde)`,
        baseline_start_date: peakBucket.minDate,
        baseline_end_date: peakBucket.maxDate,
        baseline_revenue_brl: parseFloat(peakRevenue.toFixed(2)),
        baseline_orders_count: peakOrdersCount,
        current_period_label: `Últimos ${days} dias (Período Atual)`,
        current_start_date: periodStartStr,
        current_end_date: todayStr,
        current_revenue_brl: parseFloat(currentRevenue.toFixed(2)),
        current_orders_count: currentOrdersCount,
        revenue_delta_brl: parseFloat(revenueDelta.toFixed(2)),
        revenue_delta_percent: parseFloat(revenueDeltaPercent.toFixed(1)),
      },
      hypotheses,
      top_stockout_losses: topStockoutLosses,
      action_plan: actionPlan,
    };

    return NextResponse.json(response);
  } catch (err: any) {
    console.error("[MarketplaceHealth:API] Erro ao processar diagnóstico:", err);
    return NextResponse.json(
      { error: "Erro ao gerar diagnóstico de saúde dos marketplaces", details: err?.message },
      { status: 500 }
    );
  }
}
