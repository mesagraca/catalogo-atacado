/**
 * Script idempotente de Backfill do histórico completo de pedidos da Tray Commerce
 * para a tabela `tray_orders_history` no Supabase.
 *
 * Resolve a limitação de 90 dias do endpoint de listagem `GET /web_api/orders`
 * buscando os pedidos históricos anteriores via `GET /web_api/orders/{id}/complete`
 * e todos os pedidos da janela recente de 90 dias.
 *
 * LGPD: Nenhum dado pessoal identificável (nome, CPF, e-mail, telefone ou endereço)
 * é armazenado — apenas cidade/UF e dados financeiros/produtos do pedido.
 */

import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const PROJECT_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");
const require = createRequire(path.join(PROJECT_ROOT, "package.json"));
const { createClient } = require("@supabase/supabase-js");

function loadEnvLocal() {
  const envPath = path.join(PROJECT_ROOT, ".env.local");
  if (!fs.existsSync(envPath)) return;
  const content = fs.readFileSync(envPath, "utf8");
  for (const line of content.split("\n")) {
    const match = line.match(/^([^#=]+)=(.*)$/);
    if (match && !process.env[match[1].trim()]) {
      process.env[match[1].trim()] = match[2].trim().replace(/^["']|["']$/g, "");
    }
  }
}

loadEnvLocal();

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!supabaseUrl || !supabaseKey) {
  throw new Error("Variáveis NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY ausentes.");
}
const supabase = createClient(supabaseUrl, supabaseKey);

function normalizeApiBase(raw) {
  let clean = raw.trim();
  if (!clean.startsWith("http://") && !clean.startsWith("https://")) clean = `https://${clean}`;
  if (!clean.includes("/web_api")) clean = `${clean.replace(/\/+$/, "")}/web_api`;
  return clean.replace(/\/+$/, "");
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let activeSession = null;

async function getSession() {
  if (activeSession) return activeSession;
  const { data, error } = await supabase
    .from("tray_session")
    .select("*")
    .eq("id", "default")
    .single();
  if (error || !data?.access_token) {
    throw new Error("Sessão da Tray não encontrada no Supabase.");
  }
  activeSession = {
    api_base: normalizeApiBase(data.api_base),
    access_token: data.access_token,
    refresh_token: data.refresh_token,
  };
  return activeSession;
}

async function refreshSession() {
  const sess = await getSession();
  const url = `${sess.api_base}/auth?refresh_token=${encodeURIComponent(sess.refresh_token)}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Falha ao renovar token Tray (HTTP ${res.status})`);
  const data = await res.json();
  activeSession = {
    ...sess,
    access_token: data.access_token,
    refresh_token: data.refresh_token,
  };
  await supabase.from("tray_session").upsert(
    {
      id: "default",
      api_base: activeSession.api_base,
      access_token: data.access_token,
      refresh_token: data.refresh_token,
      date_expiration_access_token: data.date_expiration_access_token || "",
      date_expiration_refresh_token: data.date_expiration_refresh_token || "",
      updated_at: new Date().toISOString(),
    },
    { onConflict: "id" }
  );
  return activeSession;
}

/**
 * Executa fetch na API da Tray respeitando rate limit (HTTP 429) e renovação de token (HTTP 401).
 */
async function trayFetchSafe(endpoint, allowNotFound = false) {
  let sess = await getSession();
  const clean = endpoint.startsWith("/") ? endpoint.slice(1) : endpoint;
  const sep = clean.includes("?") ? "&" : "?";

  for (let attempt = 1; attempt <= 5; attempt++) {
    const url = `${sess.api_base}/${clean}${sep}access_token=${sess.access_token}`;
    const res = await fetch(url);

    if (res.status === 401 && sess.refresh_token) {
      sess = await refreshSession();
      continue;
    }

    if (res.status === 429) {
      const waitMs = 2000 * attempt;
      console.warn(`[Backfill:RateLimit] HTTP 429 em ${clean}. Aguardando ${waitMs}ms...`);
      await sleep(waitMs);
      continue;
    }

    if (allowNotFound && (res.status === 404 || res.status === 400)) {
      return null;
    }

    if (!res.ok) {
      if (attempt < 5) {
        await sleep(800 * attempt);
        continue;
      }
      const txt = await res.text().catch(() => "");
      throw new Error(`HTTP ${res.status} em ${clean}: ${txt.slice(0, 200)}`);
    }

    return await res.json();
  }
  return null;
}

/**
 * Sanitiza um pedido completo da Tray removendo PII do cliente antes de persistir no Supabase.
 */
function mapCompleteOrderToRow(orderObj) {
  const o = orderObj.Order || orderObj;
  const cleanProducts = (o.ProductsSold || []).map((item) => {
    const p = item.ProductsSold || item;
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
    customer_city: o.Customer?.city ? String(o.Customer.city) : null,
    customer_state: o.Customer?.state ? String(o.Customer.state) : null,
    products_sold: cleanProducts,
    tray_modified_at: o.modified ? String(o.modified) : null,
    synced_at: new Date().toISOString(),
  };
}

async function upsertBatch(rows) {
  if (!rows.length) return;
  const { error } = await supabase
    .from("tray_orders_history")
    .upsert(rows, { onConflict: "tray_order_id" });
  if (error) {
    throw new Error(`Erro ao fazer upsert no Supabase: ${error.message}`);
  }
}

async function main() {
  console.log("[Backfill:Start] Iniciando resgate completo do histórico de pedidos da Tray...");

  // 1. Verificar IDs já existentes no Supabase para ser idempotente e rápido
  const { data: existingRows } = await supabase
    .from("tray_orders_history")
    .select("tray_order_id, status, total");
  const existingMap = new Map();
  for (const r of existingRows || []) {
    existingMap.set(Number(r.tray_order_id), r);
  }
  console.log(`[Backfill:DB] Pedidos já persistidos no Supabase: ${existingMap.size}`);

  // 2. Listar todos os pedidos da janela recente (90 dias) paginando até o final
  const recentOrderIds = [];
  let page = 1;
  while (true) {
    const res = await trayFetchSafe(`orders?sort=id_desc&limit=50&page=${page}`);
    const orders = res?.Orders || [];
    if (!orders.length) break;
    for (const item of orders) {
      recentOrderIds.push(Number(item.Order.id));
    }
    const total = Number(res?.paging?.total || 0);
    if (recentOrderIds.length >= total) break;
    page++;
    await sleep(350);
  }

  const minRecentId = recentOrderIds.length ? Math.min(...recentOrderIds) : 1;
  const maxRecentId = recentOrderIds.length ? Math.max(...recentOrderIds) : 0;
  console.log(
    `[Backfill:Recent] Janela recente (90d): ${recentOrderIds.length} pedidos (IDs ${minRecentId}..${maxRecentId})`
  );

  // 3. Descobrir se há pedidos com ID par antes de minRecentId (amostra rápida)
  let hasEvenIds = false;
  for (const testId of [2, 4, 6, 10, 44, 100, 200, 344]) {
    if (testId >= minRecentId) continue;
    const res = await trayFetchSafe(`orders/${testId}`, true);
    if (res && res.Order) {
      hasEvenIds = true;
      break;
    }
    await sleep(300);
  }
  // Também checar paridade nos pedidos recentes
  const anyEvenRecent = recentOrderIds.some((id) => id % 2 === 0);
  if (anyEvenRecent) hasEvenIds = true;
  console.log(`[Backfill:Parity] IDs pares detectados: ${hasEvenIds}`);

  // 4. Montar lista completa de IDs a buscar (históricos < minRecentId + todos os recentes)
  const historicalIds = [];
  for (let id = 1; id < minRecentId; id++) {
    if (!hasEvenIds && id % 2 === 0) continue;
    if (!existingMap.has(id)) {
      historicalIds.push(id);
    }
  }

  // Sempre atualizar os pedidos recentes (para garantir status atualizado)
  const allTargetIds = [...historicalIds, ...recentOrderIds];
  console.log(
    `[Backfill:Queue] Total a consultar em /orders/{id}/complete: ${allTargetIds.length} (${historicalIds.length} históricos + ${recentOrderIds.length} recentes)`
  );

  // 5. Buscar respeitando limite seguro (~2.5 req/seg = 150 req/min < 180 req/min da Tray)
  const batchToSave = [];
  let foundCount = 0;
  let notFoundCount = 0;
  const concurrency = 2;

  for (let i = 0; i < allTargetIds.length; i += concurrency) {
    const chunk = allTargetIds.slice(i, i + concurrency);
    const results = await Promise.all(
      chunk.map((id) => trayFetchSafe(`orders/${id}/complete`, true))
    );

    for (const res of results) {
      if (res && res.Order && res.Order.date) {
        batchToSave.push(mapCompleteOrderToRow(res));
        foundCount++;
      } else {
        notFoundCount++;
      }
    }

    if (batchToSave.length >= 25) {
      await upsertBatch(batchToSave.splice(0, batchToSave.length));
    }

    if ((i + concurrency) % 40 === 0 || i + concurrency >= allTargetIds.length) {
      console.log(
        `[Backfill:Progress] Processados ${Math.min(i + concurrency, allTargetIds.length)}/${allTargetIds.length} | Encontrados: ${foundCount} | Vazios: ${notFoundCount}`
      );
    }

    // 2 reqs a cada 850ms ≈ 141 req/min (seguro abaixo do teto de 180 req/min da Tray)
    await sleep(850);
  }

  if (batchToSave.length > 0) {
    await upsertBatch(batchToSave);
  }

  // 6. Auditoria final da distribuição mensal persistida no Supabase
  const { data: finalRows, error: finalErr } = await supabase
    .from("tray_orders_history")
    .select("tray_order_id, order_date, status, total, partial_total")
    .order("order_date", { ascending: true });

  if (finalErr) throw finalErr;

  const byMonth = {};
  for (const r of finalRows || []) {
    const ym = String(r.order_date).slice(0, 7);
    if (!byMonth[ym]) byMonth[ym] = { total: 0, approved: 0, cancelled: 0, revenueApproved: 0 };
    byMonth[ym].total++;
    const isCanc = (r.status || "").toUpperCase().includes("CANCELADO");
    if (isCanc) {
      byMonth[ym].cancelled++;
    } else {
      byMonth[ym].approved++;
      byMonth[ym].revenueApproved += Number(r.total || r.partial_total || 0);
    }
  }

  console.log("[Backfill:Done] Resumo completo persistido no Supabase:");
  console.log(
    JSON.stringify(
      {
        totalOrdersStored: (finalRows || []).length,
        minDate: finalRows?.[0]?.order_date,
        maxDate: finalRows?.[finalRows.length - 1]?.order_date,
        byMonth,
      },
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error("[Backfill:Fatal]", err.message);
  process.exit(1);
});
