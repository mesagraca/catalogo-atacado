/**
 * Shopee Open Platform API v2 - Ads Sync & Balance Service
 * Sincronizador automatico de metricas diarias e saldo de Shopee Ads com auto-refresh persistido no Supabase.
 *
 * @description
 * 1. Carrega e persiste a sessao OAuth da Shopee na tabela `tray_session` (id="shopee_default") do Supabase,
 *    garantindo compartilhamento entre todas as funcoes serverless da Vercel.
 * 2. Renova automaticamente o access_token (expiracao de 4h) usando o refresh_token (30 dias) via Mutex singleton.
 * 3. Consulta o desempenho diario consolidado oficial da loja via `/api/v2/ads/get_all_cpc_ads_daily_performance`
 *    (com fallback automatico em caso de erro de token HTTP 403/invalid_acceess_token).
 * 4. Expoe `getShopeeAdsBalance()` via `/api/v2/ads/get_total_balance` com cache de 5 minutos.
 *
 * @category Admin/Integrations
 * @since v4.3.0
 */

import crypto from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { supabaseAdmin } from "@/lib/supabase";

export interface ShopeeSessionConfig {
  partnerId: number;
  partnerKey: string;
  shopId: number;
  apiBase: string;
  accessToken: string;
  refreshToken: string;
  accessTokenExpiresAt?: string;
  updatedAt?: string;
}

export interface ShopeeDailyConsolidatedMetric {
  date: string; // "DD-MM-YYYY"
  impression: number;
  clicks: number;
  expense: number;
  direct_order?: number;
  broad_order?: number;
  direct_item_sold?: number;
  broad_item_sold?: number;
  direct_gmv?: number;
  broad_gmv?: number;
}

export interface ShopeeSyncResult {
  success: boolean;
  message: string;
  records_imported: number;
  total_spend: number;
  date_range: {
    start: string;
    end: string;
  };
}

export interface ShopeeBalanceResult {
  available: boolean;
  balance: number | null;
  data_timestamp?: number;
  error?: string;
}

const SHOPEE_SESSION_DB_ID = "shopee_default";
const LOCAL_SHOPEE_SESSION_PATH = "C:\\Users\\nando\\.gemini\\tray-api-ai-plugin\\.shopee_session.json";
const BALANCE_CACHE_TTL_MS = 5 * 60 * 1000;

let cachedShopeeSession: ShopeeSessionConfig | null = null;
let shopeeRefreshPromise: Promise<ShopeeSessionConfig> | null = null;
let balanceCache: { timestamp: number; data: ShopeeBalanceResult } | null = null;

/**
 * Carrega as credenciais base de parceiro/loja da Shopee a partir do ambiente.
 */
function getShopeeBaseCredentials(): {
  partnerId: number;
  partnerKey: string;
  shopId: number;
  apiBase: string;
} | null {
  const partnerIdStr = process.env.SHOPEE_PARTNER_ID;
  const partnerKey = process.env.SHOPEE_PARTNER_KEY;
  const shopIdStr = process.env.SHOPEE_SHOP_ID;
  const apiBase = (process.env.SHOPEE_API_URL || "https://partner.shopeemobile.com").replace(/\/+$/, "");

  if (!partnerIdStr || !partnerKey || !shopIdStr) {
    return null;
  }

  return {
    partnerId: parseInt(partnerIdStr, 10),
    partnerKey,
    shopId: parseInt(shopIdStr, 10),
    apiBase,
  };
}

/**
 * Verifica se o access_token da Shopee esta expirado ou a menos de `marginMinutes` de expirar.
 */
function isShopeeTokenExpiringSoon(session: ShopeeSessionConfig, marginMinutes = 20): boolean {
  if (!session.accessToken) return true;
  if (!session.accessTokenExpiresAt) return false;
  const expTs = Date.parse(session.accessTokenExpiresAt);
  if (Number.isNaN(expTs)) return false;
  return Date.now() + marginMinutes * 60 * 1000 >= expTs;
}

/**
 * Persiste a sessao renovada da Shopee no Supabase (tabela tray_session id='shopee_default') e em disco local.
 */
async function saveShopeeSession(session: ShopeeSessionConfig): Promise<void> {
  cachedShopeeSession = session;

  if (supabaseAdmin) {
    try {
      await supabaseAdmin.from("tray_session").upsert(
        {
          id: SHOPEE_SESSION_DB_ID,
          api_base: session.apiBase,
          access_token: session.accessToken,
          refresh_token: session.refreshToken,
          date_expiration_access_token: session.accessTokenExpiresAt || "",
          date_expiration_refresh_token: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
          updated_at: new Date().toISOString(),
        },
        { onConflict: "id" },
      );
    } catch {
      // Fallback silencioso para manter disponibilidade
    }
  }

  try {
    if (existsSync(LOCAL_SHOPEE_SESSION_PATH)) {
      const existing = JSON.parse(readFileSync(LOCAL_SHOPEE_SESSION_PATH, "utf-8")) as Record<string, unknown>;
      writeFileSync(
        LOCAL_SHOPEE_SESSION_PATH,
        JSON.stringify(
          {
            ...existing,
            access_token: session.accessToken,
            refresh_token: session.refreshToken,
            date_expiration_access_token: session.accessTokenExpiresAt,
            updated_at: new Date().toISOString(),
          },
          null,
          2,
        ),
        "utf-8",
      );
    }
  } catch {
    // Filesystem read-only em ambiente serverless (Vercel)
  }
}

/**
 * Carrega a configuracao ativa da sessao Shopee priorizando o Supabase (compartilhado na Vercel).
 *
 * @param {boolean} [forceRefreshFromDb=false] - Ignora cache em memoria e consulta o Supabase
 * @returns {Promise<ShopeeSessionConfig | null>} Sessao carregada ou null
 * @category Admin/Integrations
 * @since v4.3.0
 */
export async function getShopeeSession(forceRefreshFromDb = false): Promise<ShopeeSessionConfig | null> {
  const baseCreds = getShopeeBaseCredentials();
  if (!baseCreds) return null;

  if (!forceRefreshFromDb && cachedShopeeSession) {
    return cachedShopeeSession;
  }

  // 1. Prioridade maxima: Supabase (sempre tem o token mais recente rotacionado)
  if (supabaseAdmin) {
    try {
      const { data, error } = await supabaseAdmin
        .from("tray_session")
        .select("*")
        .eq("id", SHOPEE_SESSION_DB_ID)
        .maybeSingle();

      if (!error && data && data.access_token) {
        cachedShopeeSession = {
          ...baseCreds,
          accessToken: String(data.access_token),
          refreshToken: String(data.refresh_token || process.env.SHOPEE_REFRESH_TOKEN || ""),
          accessTokenExpiresAt: data.date_expiration_access_token || undefined,
          updatedAt: data.updated_at || undefined,
        };
        return cachedShopeeSession;
      }
    } catch {
      // Prossegue para os fallbacks
    }
  }

  // 2. Fallback: arquivo local de desenvolvimento
  try {
    if (existsSync(LOCAL_SHOPEE_SESSION_PATH)) {
      const local = JSON.parse(readFileSync(LOCAL_SHOPEE_SESSION_PATH, "utf-8")) as {
        access_token?: string;
        refresh_token?: string;
        date_expiration_access_token?: string;
      };
      if (local.access_token || local.refresh_token) {
        cachedShopeeSession = {
          ...baseCreds,
          accessToken: local.access_token || "",
          refreshToken: local.refresh_token || "",
          accessTokenExpiresAt: local.date_expiration_access_token,
        };
        return cachedShopeeSession;
      }
    }
  } catch {
    // Prossegue para env vars
  }

  // 3. Fallback: variaveis de ambiente
  const envAccess = process.env.SHOPEE_ACCESS_TOKEN || "";
  const envRefresh = process.env.SHOPEE_REFRESH_TOKEN || "";
  if (!envAccess && !envRefresh) return null;

  cachedShopeeSession = {
    ...baseCreds,
    accessToken: envAccess,
    refreshToken: envRefresh,
  };
  return cachedShopeeSession;
}

/**
 * Renova o access_token da Shopee com Mutex singleton para evitar rotacao dupla do refresh_token.
 *
 * @param {ShopeeSessionConfig} [current] - Sessao atual opcional
 * @returns {Promise<ShopeeSessionConfig>} Nova sessao valida persistida no Supabase
 * @throws {Error} Se o refresh_token estiver expirado ou revogado
 * @category Admin/Integrations
 * @since v4.3.0
 */
export async function refreshShopeeTokenSafe(
  current?: ShopeeSessionConfig,
): Promise<ShopeeSessionConfig> {
  if (shopeeRefreshPromise) {
    return await shopeeRefreshPromise;
  }

  shopeeRefreshPromise = (async () => {
    try {
      // Verifica se outra instancia serverless ja renovou recentemente no Supabase
      const latestDb = await getShopeeSession(true);
      if (
        latestDb &&
        latestDb.accessToken &&
        (!current || latestDb.accessToken !== current.accessToken) &&
        !isShopeeTokenExpiringSoon(latestDb, 20)
      ) {
        cachedShopeeSession = latestDb;
        return latestDb;
      }

      const target = latestDb || current;
      if (!target || !target.refreshToken) {
        throw new Error("Sem refresh_token da Shopee disponivel para renovacao.");
      }

      const path = "/api/v2/auth/access_token/get";
      const ts = Math.floor(Date.now() / 1000);
      const sign = crypto
        .createHmac("sha256", target.partnerKey)
        .update(`${target.partnerId}${path}${ts}`)
        .digest("hex");

      const url = `${target.apiBase}${path}?partner_id=${target.partnerId}&timestamp=${ts}&sign=${sign}`;
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          shop_id: target.shopId,
          refresh_token: target.refreshToken,
          partner_id: target.partnerId,
        }),
        cache: "no-store",
      });

      const json = (await res.json().catch(() => ({}))) as {
        access_token?: string;
        refresh_token?: string;
        expire_in?: number;
        error?: string;
        message?: string;
      };

      if (!res.ok || !json.access_token) {
        throw new Error(
          `Falha ao renovar token Shopee (HTTP ${res.status}): [${json.error || "unknown"}] ${json.message || ""}`,
        );
      }

      const expiresAt = new Date(Date.now() + Number(json.expire_in || 14400) * 1000).toISOString();
      const updated: ShopeeSessionConfig = {
        ...target,
        accessToken: json.access_token,
        refreshToken: json.refresh_token || target.refreshToken,
        accessTokenExpiresAt: expiresAt,
        updatedAt: new Date().toISOString(),
      };

      await saveShopeeSession(updated);
      return updated;
    } finally {
      shopeeRefreshPromise = null;
    }
  })();

  return await shopeeRefreshPromise;
}

/**
 * Gera a assinatura HMAC-SHA256 para chamadas autenticadas de loja na Shopee Open Platform API v2.
 */
export function generateShopeeSign(
  path: string,
  timestamp: number,
  config: ShopeeSessionConfig,
): string {
  const baseString = `${config.partnerId}${path}${timestamp}${config.accessToken}${config.shopId}`;
  return crypto.createHmac("sha256", config.partnerKey).update(baseString).digest("hex");
}

/**
 * Executa uma chamada GET autenticada na Shopee API v2 com auto-refresh automatico em caso de token expirado.
 */
async function shopeeAuthedGet<T>(
  path: string,
  params: Record<string, string> = {},
): Promise<{ ok: boolean; status: number; json: T & { error?: string; message?: string } }> {
  let session = await getShopeeSession();
  if (!session) {
    throw new Error("Credenciais da Shopee nao configuradas no ambiente.");
  }

  if (isShopeeTokenExpiringSoon(session, 20)) {
    session = await refreshShopeeTokenSafe(session);
  }

  const execCall = async (cfg: ShopeeSessionConfig) => {
    const ts = Math.floor(Date.now() / 1000);
    const sign = generateShopeeSign(path, ts, cfg);
    const u = new URL(`${cfg.apiBase}${path}`);
    u.searchParams.set("partner_id", String(cfg.partnerId));
    u.searchParams.set("timestamp", String(ts));
    u.searchParams.set("access_token", cfg.accessToken);
    u.searchParams.set("shop_id", String(cfg.shopId));
    u.searchParams.set("sign", sign);
    for (const [k, v] of Object.entries(params)) {
      u.searchParams.set(k, v);
    }
    const res = await fetch(u.toString(), { cache: "no-store" });
    const json = (await res.json().catch(() => ({}))) as T & { error?: string; message?: string };
    return { ok: res.ok, status: res.status, json };
  };

  let result = await execCall(session);
  const errStr = String(result.json?.error || "").toLowerCase();
  if (result.status === 403 || result.status === 401 || errStr.includes("invalid_acceess_token") || errStr.includes("invalid_access_token")) {
    session = await refreshShopeeTokenSafe(session);
    result = await execCall(session);
  }

  return result;
}

/**
 * Converte data ISO ("YYYY-MM-DD") para o formato exigido pela Shopee ("DD-MM-YYYY").
 */
export function toShopeeDate(isoDate: string): string {
  const parts = isoDate.split("-");
  if (parts.length === 3) {
    return `${parts[2]}-${parts[1]}-${parts[0]}`;
  }
  return isoDate;
}

/**
 * Converte data da Shopee ("DD-MM-YYYY") para o formato ISO ("YYYY-MM-DD").
 */
export function fromShopeeDateToISO(shopeeDate: string): string {
  const parts = shopeeDate.split("-");
  if (parts.length === 3) {
    return `${parts[2]}-${parts[1]}-${parts[0]}`;
  }
  return shopeeDate;
}

/**
 * Divide um intervalo de datas ISO em fatias continuas de no maximo `maxDays` dias.
 */
export function splitDateRangeIntoSlices(
  startIso: string,
  endIso: string,
  maxDays = 14,
): Array<{ start: string; end: string }> {
  const slices: Array<{ start: string; end: string }> = [];
  let currentStart = new Date(startIso + "T00:00:00Z");
  const targetEnd = new Date(endIso + "T00:00:00Z");

  while (currentStart <= targetEnd) {
    const nextEnd = new Date(currentStart);
    nextEnd.setUTCDate(nextEnd.getUTCDate() + (maxDays - 1));
    const sliceEnd = nextEnd > targetEnd ? targetEnd : nextEnd;

    slices.push({
      start: currentStart.toISOString().split("T")[0],
      end: sliceEnd.toISOString().split("T")[0],
    });

    currentStart = new Date(sliceEnd);
    currentStart.setUTCDate(currentStart.getUTCDate() + 1);
  }

  return slices;
}

/**
 * Consulta o saldo total disponivel (creditos) na carteira de Shopee Ads.
 *
 * @description
 * Chama `/api/v2/ads/get_total_balance` com auto-refresh transparente e cache de 5 minutos
 * para exibicao nos cards superiores da aba de Anuncios sem sobrecarregar a API.
 *
 * @param {boolean} [forceRefresh=false] - Ignora cache em memoria
 * @returns {Promise<ShopeeBalanceResult>} Saldo disponivel em reais (BRL) ou motivo de indisponibilidade
 * @example
 * const bal = await getShopeeAdsBalance();
 * // => { available: true, balance: 88.8, data_timestamp: 1796229050 }
 * @category Admin/Integrations
 * @since v4.3.0
 */
export async function getShopeeAdsBalance(forceRefresh = false): Promise<ShopeeBalanceResult> {
  if (!forceRefresh && balanceCache && Date.now() - balanceCache.timestamp < BALANCE_CACHE_TTL_MS) {
    return balanceCache.data;
  }

  try {
    const res = await shopeeAuthedGet<{
      response?: { total_balance?: number; data_timestamp?: number };
    }>("/api/v2/ads/get_total_balance");

    if (!res.ok || (res.json.error && res.json.error !== "")) {
      return {
        available: false,
        balance: null,
        error: res.json.message || res.json.error || `HTTP ${res.status}`,
      };
    }

    const rawBal = res.json.response?.total_balance;
    const data: ShopeeBalanceResult = {
      available: typeof rawBal === "number" && Number.isFinite(rawBal),
      balance: typeof rawBal === "number" && Number.isFinite(rawBal) ? Number(rawBal.toFixed(2)) : null,
      data_timestamp: res.json.response?.data_timestamp,
    };

    balanceCache = { timestamp: Date.now(), data };
    return data;
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      available: false,
      balance: null,
      error: msg,
    };
  }
}

/**
 * Executa a sincronizacao oficial de metricas diarias de Shopee Ads para o intervalo especificado.
 *
 * @description
 * 1. Garante token valido via auto-refresh persistido no Supabase.
 * 2. Fatieia o intervalo em janelas seguras de 14 dias.
 * 3. Consulta `/api/v2/ads/get_all_cpc_ads_daily_performance` (consolidado oficial da loja).
 * 4. Persiste os gastos, impressoes, cliques e conversoes de forma idempotente em `marketing_ad_spend`.
 *
 * @param {string} [startDateIso] - Data inicial em YYYY-MM-DD (padrao: 30 dias atras)
 * @param {string} [endDateIso] - Data final em YYYY-MM-DD (padrao: hoje em Brasilia)
 * @returns {Promise<ShopeeSyncResult>} Resultado consolidado da importacao
 * @category Admin/Integrations
 * @since v4.3.0
 */
export async function syncShopeeAds(
  startDateIso?: string,
  endDateIso?: string,
): Promise<ShopeeSyncResult> {
  if (!supabaseAdmin) {
    return {
      success: false,
      message: "Supabase Admin nao inicializado para persistencia de metricas.",
      records_imported: 0,
      total_spend: 0,
      date_range: { start: startDateIso || "", end: endDateIso || "" },
    };
  }

  // Usar data de Brasilia (UTC-3) para evitar deslocamento de dia apos 21h
  const nowBr = new Date(Date.now() - 3 * 60 * 60 * 1000);
  const defaultEnd = nowBr.toISOString().split("T")[0];
  const defaultStart = new Date(nowBr.getTime() - 30 * 24 * 60 * 60 * 1000).toISOString().split("T")[0];

  const startIso = startDateIso || defaultStart;
  const endIso = endDateIso || defaultEnd;

  const dateSlices = splitDateRangeIntoSlices(startIso, endIso, 14);
  const dailyMap = new Map<
    string,
    { spend: number; impressions: number; clicks: number; conversions: number; gmv: number }
  >();

  try {
    for (const slice of dateSlices) {
      const res = await shopeeAuthedGet<{
        response?: ShopeeDailyConsolidatedMetric[];
      }>("/api/v2/ads/get_all_cpc_ads_daily_performance", {
        start_date: toShopeeDate(slice.start),
        end_date: toShopeeDate(slice.end),
      });

      if (!res.ok || (res.json.error && res.json.error !== "")) {
        return {
          success: false,
          message: `Erro Shopee Ads (${slice.start} a ${slice.end}): [${res.json.error || res.status}] ${res.json.message || ""}`,
          records_imported: 0,
          total_spend: 0,
          date_range: { start: startIso, end: endIso },
        };
      }

      const metricsList = Array.isArray(res.json.response) ? res.json.response : [];
      for (const m of metricsList) {
        if (!m?.date) continue;
        const isoDate = fromShopeeDateToISO(m.date);
        dailyMap.set(isoDate, {
          spend: Number(m.expense || 0),
          impressions: Number(m.impression || 0),
          clicks: Number(m.clicks || 0),
          conversions: Number(m.broad_item_sold ?? m.broad_order ?? 0),
          gmv: Number(m.broad_gmv || 0),
        });
      }
    }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      success: false,
      message: `Falha ao sincronizar Shopee Ads: ${msg}`,
      records_imported: 0,
      total_spend: 0,
      date_range: { start: startIso, end: endIso },
    };
  }

  let importedCount = 0;
  let totalCalculatedSpend = 0;

  for (const [dateIso, metrics] of dailyMap.entries()) {
    if (metrics.spend === 0 && metrics.clicks === 0 && metrics.impressions === 0) {
      continue;
    }

    totalCalculatedSpend += metrics.spend;

    const { data: existing } = await supabaseAdmin
      .from("marketing_ad_spend")
      .select("id")
      .eq("platform", "shopee_ads")
      .eq("date", dateIso)
      .maybeSingle();

    const payload = {
      platform: "shopee_ads",
      date: dateIso,
      amount_spent: parseFloat(metrics.spend.toFixed(2)),
      impressions: metrics.impressions,
      clicks: metrics.clicks,
      conversions: metrics.conversions,
      campaign_name: "Shopee Ads Automático (Consolidado)",
      notes: metrics.gmv > 0 ? `GMV Gerado: R$ ${metrics.gmv.toFixed(2)}` : "",
      updated_at: new Date().toISOString(),
    };

    if (existing?.id) {
      await supabaseAdmin.from("marketing_ad_spend").update(payload).eq("id", existing.id);
    } else {
      await supabaseAdmin.from("marketing_ad_spend").insert(payload);
    }

    importedCount++;
  }

  // Invalida cache de saldo apos sincronizacao sob demanda
  balanceCache = null;

  const successMessage =
    importedCount > 0
      ? `Sincronizacao Shopee Ads concluida com sucesso. ${importedCount} dias importados (Total: R$ ${totalCalculatedSpend.toFixed(2)}).`
      : `Sincronizacao Shopee Ads concluida com sucesso (sem investimento registrado no periodo selecionado).`;

  return {
    success: true,
    message: successMessage,
    records_imported: importedCount,
    total_spend: parseFloat(totalCalculatedSpend.toFixed(2)),
    date_range: { start: startIso, end: endIso },
  };
}
