import { supabaseAdmin } from "@/lib/supabase";
import { trayApiFetch } from "@/lib/tray-client";

export interface StoredTrayProductSold {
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
}

export interface TrayCompleteOrderShape {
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
    Payment?: Array<{
      Payment?: {
        method?: string;
      };
    }>;
    modified?: string;
    Customer?: {
      city?: string;
      state?: string;
    };
    ProductsSold?: StoredTrayProductSold[];
  };
}

export interface StoredTrayOrderRow {
  tray_order_id: number;
  order_date: string;
  order_hour: string | null;
  status: string;
  point_sale: string;
  total: number;
  partial_total: number;
  discount: number;
  shipment: string | null;
  shipment_value: number;
  payment_method: string | null;
  payment_method_type: string | null;
  customer_city: string | null;
  customer_state: string | null;
  products_sold: StoredTrayProductSold[];
  tray_modified_at: string | null;
  synced_at: string;
}

interface TrayOrderListSummary {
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
  modified?: string;
}

export interface SyncTrayOrdersResult {
  syncedCount: number;
  totalRecentChecked: number;
  skippedDueToCooldown: boolean;
  warning: string | null;
}

const SYNC_COOLDOWN_MS = 5 * 60 * 1000;
let lastSyncTimestamp = 0;

/**
 * Converte um pedido completo da Tray em registro sanitizado para persistência no Supabase.
 *
 * @description
 * Remove explicitamente qualquer dado pessoal identificável (PII) do cliente
 * como nome, CPF, e-mail, telefone ou endereço, preservando apenas cidade/UF
 * e informações financeiras/produtos necessárias à apuração do painel.
 *
 * @param {TrayCompleteOrderShape} payload - Objeto retornado por /orders/{id}/complete
 * @returns {StoredTrayOrderRow} Registro pronto para upsert na tabela tray_orders_history
 * @example
 * const row = mapCompleteOrderToHistoryRow(trayOrderResponse);
 * @since v3.4.0
 * @category Integrations
 */
export function mapCompleteOrderToHistoryRow(
  payload: TrayCompleteOrderShape,
): StoredTrayOrderRow {
  const o = payload.Order;
  const cleanProducts: StoredTrayProductSold[] = (o.ProductsSold || []).map((item) => {
    const p = item.ProductsSold;
    return {
      ProductsSold: {
        product_id: String(p.product_id || ""),
        name: String(p.name || ""),
        reference: p.reference ? String(p.reference) : "",
        price: String(p.price || "0"),
        cost_price: p.cost_price != null ? String(p.cost_price) : undefined,
        quantity: String(p.quantity || "1"),
        url: p.url ? { http: p.url.http, https: p.url.https } : undefined,
        ProductSoldImage: Array.isArray(p.ProductSoldImage)
          ? p.ProductSoldImage.slice(0, 1).map((img) => ({
              http: img.http,
              https: img.https,
              thumbs: img.thumbs
                ? {
                    "90": img.thumbs["90"],
                    "180": img.thumbs["180"],
                  }
                : undefined,
            }))
          : [],
      },
    };
  });

  const cleanDate = String(o.date || "").split(" ")[0];
  const rawPaymentMethod =
    (o.payment_method && String(o.payment_method).trim()) ||
    (Array.isArray(o.Payment) && o.Payment[0]?.Payment?.method
      ? String(o.Payment[0].Payment.method).trim()
      : "");
  const rawPaymentType = o.payment_method_type ? String(o.payment_method_type).trim() : "";

  return {
    tray_order_id: Number(o.id),
    order_date: cleanDate,
    order_hour: o.hour ? String(o.hour) : null,
    status: String(o.status || ""),
    point_sale: String(o.point_sale || ""),
    total: Number(o.total || 0),
    partial_total: Number(o.partial_total || 0),
    discount: Number(o.discount || 0),
    shipment: o.shipment ? String(o.shipment) : null,
    shipment_value: Number(o.shipment_value || 0),
    payment_method: rawPaymentMethod || null,
    payment_method_type: rawPaymentType || null,
    customer_city: o.Customer?.city ? String(o.Customer.city) : null,
    customer_state: o.Customer?.state ? String(o.Customer.state) : null,
    products_sold: cleanProducts,
    tray_modified_at: o.modified ? String(o.modified) : null,
    synced_at: new Date().toISOString(),
  };
}

/**
 * Reconstrói um pedido no formato TrayCompleteOrderShape a partir de uma linha do Supabase.
 *
 * @param {StoredTrayOrderRow} row - Linha recuperada de tray_orders_history
 * @returns {TrayCompleteOrderShape} Objeto compatível com o motor financeiro do dashboard
 * @example
 * const order = mapHistoryRowToCompleteOrder(dbRow);
 * @since v3.4.0
 * @category Integrations
 */
export function mapHistoryRowToCompleteOrder(
  row: StoredTrayOrderRow,
): TrayCompleteOrderShape {
  return {
    Order: {
      id: String(row.tray_order_id),
      date: String(row.order_date).split("T")[0],
      hour: row.order_hour || undefined,
      status: row.status || "",
      total: String(row.total ?? 0),
      partial_total: String(row.partial_total ?? 0),
      discount: String(row.discount ?? 0),
      point_sale: row.point_sale || "",
      shipment: row.shipment || undefined,
      shipment_value: String(row.shipment_value ?? 0),
      payment_method: row.payment_method || undefined,
      payment_method_type: row.payment_method_type || undefined,
      Customer: {
        city: row.customer_city || undefined,
        state: row.customer_state || undefined,
      },
      ProductsSold: Array.isArray(row.products_sold) ? row.products_sold : [],
    },
  };
}

/**
 * Executa requisição à API da Tray com backoff exponencial em caso de HTTP 429 (rate limit).
 *
 * @template T - Tipo esperado da resposta JSON
 * @param {string} endpoint - Endpoint relativo na API da Tray
 * @param {number} [maxAttempts=3] - Máximo de tentativas
 * @returns {Promise<T>} Resposta JSON tipada
 * @throws {Error} Quando todas as tentativas falham
 * @since v3.4.0
 * @category Integrations
 */
async function trayFetchWithBackoff<T>(endpoint: string, maxAttempts = 3): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await trayApiFetch<T>(endpoint);
    } catch (err) {
      lastError = err;
      const msg = err instanceof Error ? err.message : String(err);
      const isRateLimit = msg.includes("429");
      if (attempt < maxAttempts) {
        const waitMs = isRateLimit ? 1500 * attempt : 350 * attempt;
        await new Promise((resolve) => setTimeout(resolve, waitMs));
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

/**
 * Busca todas as páginas de pedidos da janela recente (90 dias) da Tray Commerce.
 *
 * @returns {Promise<TrayOrderListSummary[]>} Lista completa de resumos de pedidos recentes
 * @since v3.4.0
 * @category Integrations
 */
async function fetchAllRecentOrderSummaries(): Promise<TrayOrderListSummary[]> {
  const summaries: TrayOrderListSummary[] = [];
  let page = 1;
  const maxPages = 20;

  while (page <= maxPages) {
    const res = await trayFetchWithBackoff<{
      Orders?: Array<{ Order: TrayOrderListSummary }>;
      paging?: { total: number };
    }>(`orders?sort=id_desc&limit=50&page=${page}`);

    const pageItems = res?.Orders || [];
    if (pageItems.length === 0) break;

    for (const item of pageItems) {
      if (item?.Order?.id) summaries.push(item.Order);
    }

    const total = Number(res?.paging?.total || 0);
    if (total > 0 && summaries.length >= total) break;
    if (pageItems.length < 50) break;
    page++;
  }

  return summaries;
}

/**
 * Verifica se um resumo de pedido da Tray diverge do registro já salvo no Supabase.
 */
function hasOrderChanged(
  summary: TrayOrderListSummary,
  existing?: {
    status: string;
    total: number;
    partial_total: number;
    discount: number;
    shipment_value: number;
    payment_method?: string | null;
  },
): boolean {
  if (!existing) return true;
  if ((summary.status || "") !== (existing.status || "")) return true;
  if (Math.abs(Number(summary.total || 0) - Number(existing.total || 0)) > 0.01) return true;
  if (Math.abs(Number(summary.partial_total || 0) - Number(existing.partial_total || 0)) > 0.01) return true;
  if (Math.abs(Number(summary.discount || 0) - Number(existing.discount || 0)) > 0.01) return true;
  if (Math.abs(Number(summary.shipment_value || 0) - Number(existing.shipment_value || 0)) > 0.01) return true;
  const ps = (summary.point_sale || "").toUpperCase();
  const isDirectTray = !ps.includes("SHOPEE") && !ps.includes("MERCADO") && !ps.includes("TIKTOK");
  if (isDirectTray && existing.payment_method === null) return true;
  return false;
}

/**
 * Sincroniza incrementalmente os pedidos recentes (janela de 90 dias) da Tray para o Supabase.
 *
 * @description
 * 1. Aplica cooldown de 5 minutos em memória (ignorado quando force=true).
 * 2. Pagina todos os pedidos da janela recente de 90 dias na Tray.
 * 3. Compara com os registros existentes em `tray_orders_history` e baixa `/complete`
 *    apenas para pedidos novos ou alterados (status/valores).
 * 4. Persiste os registros sanitizados (sem PII) via upsert atômico.
 *
 * @param {object} [options] - Opções de execução
 * @param {boolean} [options.force=false] - Ignora cooldown em memória
 * @returns {Promise<SyncTrayOrdersResult>} Métricas da sincronização
 * @example
 * const result = await syncRecentTrayOrdersToSupabase({ force: true });
 * @since v3.4.0
 * @category Integrations
 */
export async function syncRecentTrayOrdersToSupabase(options?: {
  force?: boolean;
}): Promise<SyncTrayOrdersResult> {
  const force = options?.force ?? false;

  if (!supabaseAdmin) {
    return {
      syncedCount: 0,
      totalRecentChecked: 0,
      skippedDueToCooldown: false,
      warning: "Cliente administrativo do Supabase não configurado.",
    };
  }

  if (!force && Date.now() - lastSyncTimestamp < SYNC_COOLDOWN_MS) {
    return {
      syncedCount: 0,
      totalRecentChecked: 0,
      skippedDueToCooldown: true,
      warning: null,
    };
  }

  try {
    const recentSummaries = await fetchAllRecentOrderSummaries();
    if (recentSummaries.length === 0) {
      lastSyncTimestamp = Date.now();
      return { syncedCount: 0, totalRecentChecked: 0, skippedDueToCooldown: false, warning: null };
    }

    const recentIds = recentSummaries.map((o) => Number(o.id)).filter((id) => id > 0);
    const { data: existingRows } = await supabaseAdmin
      .from("tray_orders_history")
      .select("tray_order_id, status, total, partial_total, discount, shipment_value, payment_method")
      .in("tray_order_id", recentIds);

    const existingMap = new Map<
      number,
      {
        status: string;
        total: number;
        partial_total: number;
        discount: number;
        shipment_value: number;
        payment_method?: string | null;
      }
    >();
    for (const r of existingRows || []) {
      existingMap.set(Number(r.tray_order_id), {
        status: String(r.status || ""),
        total: Number(r.total || 0),
        partial_total: Number(r.partial_total || 0),
        discount: Number(r.discount || 0),
        shipment_value: Number(r.shipment_value || 0),
        payment_method: r.payment_method ?? null,
      });
    }

    const toFetch = recentSummaries.filter((s) => hasOrderChanged(s, existingMap.get(Number(s.id))));
    const rowsToUpsert: StoredTrayOrderRow[] = [];
    const concurrency = 4;

    for (let i = 0; i < toFetch.length; i += concurrency) {
      const chunk = toFetch.slice(i, i + concurrency);
      const resolved = await Promise.all(
        chunk.map(async (summary) => {
          try {
            const complete = await trayFetchWithBackoff<TrayCompleteOrderShape>(
              `orders/${summary.id}/complete`,
              3,
            );
            if (complete?.Order?.date) {
              return mapCompleteOrderToHistoryRow(complete);
            }
          } catch {
            // Fallback com dados do resumo caso /complete falhe temporariamente
          }
          return mapCompleteOrderToHistoryRow({
            Order: {
              ...summary,
              ProductsSold: [],
            },
          });
        }),
      );
      rowsToUpsert.push(...resolved);
    }

    if (rowsToUpsert.length > 0) {
      const { error } = await supabaseAdmin
        .from("tray_orders_history")
        .upsert(rowsToUpsert, { onConflict: "tray_order_id" });
      if (error) {
        throw new Error(`Falha no upsert tray_orders_history: ${error.message}`);
      }
    }

    lastSyncTimestamp = Date.now();
    return {
      syncedCount: rowsToUpsert.length,
      totalRecentChecked: recentSummaries.length,
      skippedDueToCooldown: false,
      warning: null,
    };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      syncedCount: 0,
      totalRecentChecked: 0,
      skippedDueToCooldown: false,
      warning: `Conexão com a Tray Commerce temporariamente indisponível (${msg}). Exibindo histórico sincronizado no banco.`,
    };
  }
}

/**
 * Carrega pedidos históricos completos armazenados no Supabase, com paginação segura.
 *
 * @description
 * Lê a tabela `tray_orders_history` em lotes de 1000 registros para evitar truncamento
 * do PostgREST, aplicando filtro opcional por intervalo de datas [startDate, endDate].
 *
 * @param {string} [startDate] - Data inicial (YYYY-MM-DD) inclusiva
 * @param {string} [endDate] - Data final (YYYY-MM-DD) inclusiva
 * @returns {Promise<TrayCompleteOrderShape[]>} Pedidos completos no intervalo
 * @example
 * const orders = await loadHistoricalOrdersFromSupabase("2026-05-01", "2026-12-01");
 * @since v3.4.0
 * @category Integrations
 */
export async function loadHistoricalOrdersFromSupabase(
  startDate?: string,
  endDate?: string,
): Promise<TrayCompleteOrderShape[]> {
  if (!supabaseAdmin) return [];

  const allRows: StoredTrayOrderRow[] = [];
  const pageSize = 1000;
  let from = 0;

  while (true) {
    let query = supabaseAdmin
      .from("tray_orders_history")
      .select("*")
      .order("order_date", { ascending: false })
      .order("tray_order_id", { ascending: false })
      .range(from, from + pageSize - 1);

    if (startDate) query = query.gte("order_date", startDate);
    if (endDate) query = query.lte("order_date", endDate);

    const { data, error } = await query;
    if (error) {
      throw new Error(`Erro ao consultar tray_orders_history: ${error.message}`);
    }
    const rows = (data || []) as StoredTrayOrderRow[];
    allRows.push(...rows);
    if (rows.length < pageSize) break;
    from += pageSize;
  }

  return allRows.map(mapHistoryRowToCompleteOrder);
}
