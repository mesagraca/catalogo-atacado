"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import marketplacePricesRaw from "@/data/marketplace_prices.json";
import { SHEET_COSTS_CATALOG, resolveExactProductCostDetails } from "@/lib/sheet-costs";
import {
  DEFAULT_PRICING_TAX_CONFIG,
  evaluateChannelPrice,
  resolveTrayPlanFees,
  runOmnichannelSimulation,
  type ChannelSimulationResult,
  type MarginHealthZone,
  type PricingChannelKey,
  type PricingGoalMode,
  type PricingSimulationInput,
  type PricingTaxConfig,
  type RoundingMode,
  type SitePaymentProfile,
  type TrayPlanKey,
} from "@/lib/pricing-simulator";
import type { Product } from "@/types/catalog";
import type { DashboardResponse, ProductProfitSummary } from "@/types/dashboard";

interface MarketplacePriceEntry {
  sku: string;
  name?: string;
  base_price?: number;
  channels?: {
    site?: number;
    shopee?: number;
    mercadolivre?: number;
    tiktok?: number;
  };
}

interface ChannelCurrentPrices {
  site?: number;
  shopee?: number;
  mercadolivre?: number;
  tiktok?: number;
}

const MARKETPLACE_PRICES_MAP = marketplacePricesRaw as Record<string, MarketplacePriceEntry>;

const money = (v?: number | null) =>
  v == null
    ? "R$ 0,00"
    : new Intl.NumberFormat("pt-BR", {
        style: "currency",
        currency: "BRL",
      }).format(v);

const pct = (v?: number | null) =>
  v == null ? "0,0%" : `${v.toFixed(1).replace(".", ",")}%`;

function normalizeText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function stripKitSuffix(normalizedName: string): string {
  return normalizedName
    .replace(/\bKIT\s*\d+\s*(UN|UNIDADES|PCS|PECAS)?\b/g, "")
    .replace(/\b\d+\s*(UN|UNIDADES|PCS|PECAS)\b/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function detectKitQtyFromText(text?: string | null): number | null {
  if (!text) return null;
  const norm = normalizeText(text);
  const kitMatch = norm.match(/\bKIT\s*(?:COM\s*)?(\d+)\b/) || norm.match(/\b(\d+)\s*(?:UN|UNIDADES|PCS|PECAS)\b/);
  if (!kitMatch) return null;
  const n = Number(kitMatch[1]);
  if (n >= 2 && n <= 12) return n;
  return null;
}

type SimulatorMode = "discover" | "reverse";
type PickerTab = "catalog" | "factory";

interface VisualCatalogItem {
  id: string;
  name: string;
  sku: string;
  collection: string;
  imageUrl: string | null;
  unitCost: number;
  refKitQty: number;
  currentPrices: ChannelCurrentPrices;
  unitsSold: number;
}

interface PricingCalculatorClientProps {
  /** Lista consolidada de produtos já carregados pelo dashboard para importação rápida */
  catalogProducts: ProductProfitSummary[];
  /** Pedidos recentes do dashboard para enriquecer preços reais vendidos por canal (ex: TikTok) */
  recentOrders?: DashboardResponse["recent_orders"];
}

function getHealthBadge(health: MarginHealthZone): { cls: string; dot: string; label: string } {
  if (health === "healthy") {
    return {
      cls: "bg-emerald-50 text-emerald-800 border-emerald-200",
      dot: "bg-emerald-500",
      label: "Saudável",
    };
  }
  if (health === "warning") {
    return {
      cls: "bg-amber-50 text-amber-900 border-amber-200",
      dot: "bg-amber-500",
      label: "Atenção",
    };
  }
  return {
    cls: "bg-rose-50 text-rose-800 border-rose-200",
    dot: "bg-rose-500",
    label: "Baixa",
  };
}

function getChannelIconSrc(channel: PricingChannelKey): string {
  if (channel === "shopee") return "/icons/shopee.png";
  if (channel === "mercadolivre") return "/icons/mercadolivre.png";
  if (channel === "tiktok") return "/icons/tiktok.ico";
  return "/icons/tray.png";
}

/**
 * Tooltip explicativo acessível por hover (desktop) e toque/clique (mobile).
 */
function InfoTooltip({
  text,
  align = "center",
}: {
  text: string;
  align?: "left" | "center" | "right";
}) {
  const [open, setOpen] = useState(false);
  const posCls =
    align === "left"
      ? "left-0"
      : align === "right"
      ? "right-0"
      : "left-1/2 -translate-x-1/2";

  return (
    <span
      className="relative inline-flex items-center align-middle"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setOpen((prev) => !prev);
        }}
        aria-label={text}
        className="w-4 h-4 rounded-full bg-stone-200/90 hover:bg-amber-950 hover:text-white text-stone-600 text-[10px] font-extrabold inline-flex items-center justify-center transition cursor-help flex-shrink-0"
      >
        i
      </button>
      {open && (
        <span
          role="tooltip"
          className={`absolute bottom-full mb-2 ${posCls} z-50 w-60 sm:w-64 p-2.5 rounded-xl bg-stone-900 text-white text-[11px] font-normal normal-case tracking-normal leading-relaxed shadow-xl border border-stone-700 pointer-events-none`}
        >
          {text}
        </span>
      )}
    </span>
  );
}

/**
 * Miniatura de produto com fallback neutro limpo.
 */
function ProductThumb({
  src,
  alt,
  sizeClass = "w-10 h-10",
  isNewProduct = false,
}: {
  src: string | null;
  alt: string;
  sizeClass?: string;
  isNewProduct?: boolean;
}) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  if (!src || failed) {
    return (
      <div
        className={`${sizeClass} rounded-lg border flex items-center justify-center text-sm flex-shrink-0 ${
          isNewProduct
            ? "border-amber-200 bg-amber-50 text-amber-800"
            : "border-stone-200 bg-stone-100 text-stone-400"
        }`}
      >
        {isNewProduct ? "✨" : "🧵"}
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      loading="lazy"
      onError={() => setFailed(true)}
      className={`${sizeClass} rounded-lg border border-stone-200 bg-stone-50 object-cover flex-shrink-0`}
    />
  );
}

/**
 * Barra visual proporcional interativa que mostra para onde vai cada real da venda
 * (Custo / Taxas e Impostos / Lucro), com card hover/clique detalhando cada componente.
 *
 * @param {object} props - Propriedades da barra de composição
 * @param {ChannelSimulationResult} props.result - Resultado financeiro calculado para o canal
 * @param {number} [props.unitCost] - Custo unitário de cada peça (R$)
 * @param {number} [props.kitQty=1] - Quantidade de peças no anúncio/kit
 * @param {number} [props.extraPackagingCost=0] - Custo adicional de embalagem/etiqueta (R$)
 * @param {number} [props.taxPercent=5] - Alíquota de imposto aplicada (%)
 * @param {number} [props.adsPercent=0] - Percentual de Ads embutido (%)
 * @returns {JSX.Element} Barra interativa com cards de detalhamento no hover/toque
 * @since v4.8.0
 * @category Dashboard
 */
function CompositionBar({
  result,
  unitCost,
  kitQty = 1,
  extraPackagingCost = 0,
  taxPercent = 5,
  adsPercent = 0,
}: {
  result: ChannelSimulationResult;
  unitCost?: number;
  kitQty?: number;
  extraPackagingCost?: number;
  taxPercent?: number;
  adsPercent?: number;
}) {
  const [activeSegment, setActiveSegment] = useState<"cost" | "fees" | "profit" | null>(null);
  const base = Math.max(0.01, result.effectivePrice);
  const costPct = Math.max(0, Math.min(100, (result.totalCost / base) * 100));
  const feePct = Math.max(0, Math.min(100 - costPct, (result.totalDeductions / base) * 100));
  const profitPct = Math.max(0, 100 - costPct - feePct);
  const merchandiseCost = Math.max(0, result.totalCost - extraPackagingCost);

  const toggleSegment = (seg: "cost" | "fees" | "profit") => {
    setActiveSegment((prev) => (prev === seg ? null : seg));
  };

  const popoverAlignCls =
    activeSegment === "cost"
      ? "left-0"
      : activeSegment === "profit"
      ? "right-0"
      : "left-1/2 -translate-x-1/2";

  return (
    <div className="relative space-y-1.5" onMouseLeave={() => setActiveSegment(null)}>
      {activeSegment && (
        <div
          role="tooltip"
          className={`absolute bottom-full mb-2.5 ${popoverAlignCls} z-40 w-72 sm:w-80 rounded-xl bg-stone-900 text-white p-3.5 shadow-2xl border border-stone-700 text-[11px] leading-relaxed`}
        >
          {activeSegment === "cost" && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-stone-700/80">
                <span className="font-bold text-stone-100 inline-flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-stone-400" />
                  Detalhamento do Custo
                </span>
                <span className="font-mono font-bold text-stone-300">{pct(costPct)} da venda</span>
              </div>
              <div className="flex items-center justify-between gap-2 text-stone-300">
                <span>
                  Mercadoria{unitCost != null ? ` (${kitQty}× ${money(unitCost)})` : ""}
                </span>
                <strong className="text-white tabular-nums">{money(merchandiseCost)}</strong>
              </div>
              {extraPackagingCost > 0 && (
                <div className="flex items-center justify-between gap-2 text-stone-300">
                  <span>Embalagem / envio extra</span>
                  <strong className="text-white tabular-nums">{money(extraPackagingCost)}</strong>
                </div>
              )}
              <div className="pt-1.5 border-t border-stone-700/80 flex items-center justify-between gap-2">
                <span className="font-semibold text-stone-200">Custo total</span>
                <strong className="text-white text-xs tabular-nums">{money(result.totalCost)}</strong>
              </div>
              {result.markupMultiplier > 0 && (
                <p className="text-[10px] text-stone-400">
                  Markup sobre custo: <strong className="text-stone-200">{result.markupMultiplier.toFixed(2).replace(".", ",")}x</strong>
                </p>
              )}
            </div>
          )}

          {activeSegment === "fees" && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-stone-700/80">
                <span className="font-bold text-amber-300 inline-flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-amber-400" />
                  Taxas, Frete e Impostos
                </span>
                <span className="font-mono font-bold text-amber-200">{pct(feePct)} da venda</span>
              </div>
              <p className="text-[10px] text-stone-400">{result.ruleNote}</p>
              {result.commissionAmount > 0 && (
                <div className="flex items-center justify-between gap-2 text-stone-300">
                  <span>Comissão / Gateway ({pct(result.commissionPercent)})</span>
                  <strong className="text-white tabular-nums">{money(result.commissionAmount)}</strong>
                </div>
              )}
              {result.fixedFeeAmount > 0 && (
                <div className="flex items-center justify-between gap-2 text-stone-300">
                  <span>Taxa fixa / operacional</span>
                  <strong className="text-white tabular-nums">{money(result.fixedFeeAmount)}</strong>
                </div>
              )}
              {result.shippingCost > 0 && (
                <div className="flex items-center justify-between gap-2 text-stone-300">
                  <span>Frete suportado pela loja</span>
                  <strong className="text-white tabular-nums">{money(result.shippingCost)}</strong>
                </div>
              )}
              <div className="flex items-center justify-between gap-2 text-stone-300">
                <span>Imposto Simples Nacional ({pct(taxPercent)})</span>
                <strong className="text-amber-300 tabular-nums">{money(result.taxAmount)}</strong>
              </div>
              {result.adsAmount > 0 && (
                <div className="flex items-center justify-between gap-2 text-stone-300">
                  <span>Verba de Ads ({pct(adsPercent)})</span>
                  <strong className="text-white tabular-nums">{money(result.adsAmount)}</strong>
                </div>
              )}
              <div className="pt-1.5 border-t border-stone-700/80 flex items-center justify-between gap-2">
                <span className="font-semibold text-stone-200">Total descontado</span>
                <strong className="text-amber-300 text-xs tabular-nums">{money(result.totalDeductions)}</strong>
              </div>
            </div>
          )}

          {activeSegment === "profit" && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-stone-700/80">
                <span className="font-bold text-emerald-300 inline-flex items-center gap-1.5">
                  <span className={`w-2 h-2 rounded-full ${result.netProfit >= 0 ? "bg-emerald-400" : "bg-rose-400"}`} />
                  Raio-X do Lucro Líquido
                </span>
                <span className="font-mono font-bold text-emerald-200">{pct(result.netMarginPercent)}</span>
              </div>
              <div className="flex items-center justify-between gap-2 text-stone-300">
                <span>Preço efetivo da venda</span>
                <strong className="text-white tabular-nums">{money(result.effectivePrice)}</strong>
              </div>
              <div className="flex items-center justify-between gap-2 text-stone-300">
                <span>(-) Custo mercadoria + emb.</span>
                <span className="tabular-nums">-{money(result.totalCost)}</span>
              </div>
              <div className="flex items-center justify-between gap-2 text-stone-300">
                <span>(-) Taxas, frete e impostos</span>
                <span className="tabular-nums">-{money(result.totalDeductions)}</span>
              </div>
              <div className="pt-1.5 border-t border-stone-700/80 flex items-center justify-between gap-2">
                <span className="font-semibold text-stone-100">(=) Lucro limpo no bolso</span>
                <strong className={`text-xs tabular-nums ${result.netProfit >= 0 ? "text-emerald-400" : "text-rose-400"}`}>
                  {money(result.netProfit)}
                </strong>
              </div>
              <div className="flex items-center justify-between gap-2 text-[10px] text-stone-400 pt-0.5">
                <span>Empate: <strong className="text-stone-200">{money(result.breakEvenPrice)}</strong></span>
                <span>Cupom máx.: <strong className="text-stone-200">{pct(result.maxSafeDiscountPercent)}</strong></span>
              </div>
            </div>
          )}
        </div>
      )}

      <div className="h-3 w-full rounded-full bg-stone-100 overflow-hidden flex">
        <button
          type="button"
          style={{ width: `${costPct}%` }}
          onMouseEnter={() => setActiveSegment("cost")}
          onFocus={() => setActiveSegment("cost")}
          onClick={() => toggleSegment("cost")}
          aria-label={`Ver detalhes de custo: ${money(result.totalCost)}`}
          className={`h-full transition-all duration-200 cursor-pointer ${
            activeSegment === "cost" ? "bg-stone-500 brightness-110" : "bg-stone-400 hover:bg-stone-500"
          }`}
        />
        <button
          type="button"
          style={{ width: `${feePct}%` }}
          onMouseEnter={() => setActiveSegment("fees")}
          onFocus={() => setActiveSegment("fees")}
          onClick={() => toggleSegment("fees")}
          aria-label={`Ver detalhes de taxas e impostos: ${money(result.totalDeductions)}`}
          className={`h-full transition-all duration-200 cursor-pointer ${
            activeSegment === "fees" ? "bg-amber-500 brightness-105" : "bg-amber-400 hover:bg-amber-500"
          }`}
        />
        <button
          type="button"
          style={{ width: `${profitPct}%` }}
          onMouseEnter={() => setActiveSegment("profit")}
          onFocus={() => setActiveSegment("profit")}
          onClick={() => toggleSegment("profit")}
          aria-label={`Ver detalhes do lucro: ${money(result.netProfit)}`}
          className={`h-full transition-all duration-200 cursor-pointer ${
            result.netProfit >= 0
              ? activeSegment === "profit"
                ? "bg-emerald-600"
                : "bg-emerald-500 hover:bg-emerald-600"
              : activeSegment === "profit"
              ? "bg-rose-600"
              : "bg-rose-500 hover:bg-rose-600"
          }`}
        />
      </div>
      <div className="flex items-center justify-between text-[11px] text-stone-500 flex-wrap gap-x-3 gap-y-1">
        <button
          type="button"
          onMouseEnter={() => setActiveSegment("cost")}
          onClick={() => toggleSegment("cost")}
          className={`inline-flex items-center gap-1.5 rounded-md px-1 py-0.5 transition cursor-pointer ${
            activeSegment === "cost" ? "bg-stone-100 text-stone-900" : "hover:bg-stone-100/70"
          }`}
        >
          <span className="w-2 h-2 rounded-full bg-stone-400" />
          Custo <strong className="text-stone-700">{money(result.totalCost)}</strong>
        </button>
        <button
          type="button"
          onMouseEnter={() => setActiveSegment("fees")}
          onClick={() => toggleSegment("fees")}
          className={`inline-flex items-center gap-1.5 rounded-md px-1 py-0.5 transition cursor-pointer ${
            activeSegment === "fees" ? "bg-amber-50 text-amber-950" : "hover:bg-amber-50/70"
          }`}
        >
          <span className="w-2 h-2 rounded-full bg-amber-400" />
          Taxas/Imp. <strong className="text-stone-700">{money(result.totalDeductions)}</strong>
        </button>
        <button
          type="button"
          onMouseEnter={() => setActiveSegment("profit")}
          onClick={() => toggleSegment("profit")}
          className={`inline-flex items-center gap-1.5 rounded-md px-1 py-0.5 transition cursor-pointer ${
            activeSegment === "profit" ? "bg-emerald-50 text-emerald-950" : "hover:bg-emerald-50/70"
          }`}
        >
          <span
            className={`w-2 h-2 rounded-full ${
              result.netProfit >= 0 ? "bg-emerald-500" : "bg-rose-500"
            }`}
          />
          Lucro{" "}
          <strong className={result.netProfit >= 0 ? "text-emerald-700" : "text-rose-700"}>
            {money(result.netProfit)}
          </strong>
        </button>
      </div>
    </div>
  );
}

/**
 * Linha interativa de marketplace (Shopee, Mercado Livre ou TikTok Shop) com card hover
 * detalhando regra de faixa 2026, impostos, taxas fixas, frete, custo e lucro líquido.
 *
 * @since v4.8.0
 * @category Dashboard
 */
function MarketplaceChannelRow({
  result,
  unitCost,
  kitQty,
  extraPackagingCost,
  taxPercent,
  adsPercent,
  todayInfo,
  unifiedPrice,
  goalMode,
  targetMargin,
  targetProfitBrl,
}: {
  result: ChannelSimulationResult;
  unitCost: number;
  kitQty: number;
  extraPackagingCost: number;
  taxPercent: number;
  adsPercent: number;
  todayInfo?: { price: number; eval: ChannelSimulationResult };
  unifiedPrice: number;
  goalMode: PricingGoalMode;
  targetMargin: number;
  targetProfitBrl: number;
}) {
  const [hovered, setHovered] = useState(false);
  const badge = getHealthBadge(result.health);
  const barWidth = Math.max(4, Math.min(100, Math.max(0, result.netMarginPercent) * 1.8));
  const todayDiff = todayInfo ? Number((todayInfo.price - unifiedPrice).toFixed(2)) : 0;
  const todayIsLoss = todayInfo ? todayInfo.eval.netProfit < 0 : false;
  const todayMeetsGoal = todayInfo
    ? goalMode === "margin"
      ? todayInfo.eval.netMarginPercent >= targetMargin - 0.5
      : todayInfo.eval.netProfit >= targetProfitBrl - 0.5
    : false;
  const merchandiseCost = Math.max(0, result.totalCost - extraPackagingCost);

  return (
    <div
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onClick={() => setHovered((prev) => !prev)}
      className={`relative rounded-xl border px-3.5 py-2.5 space-y-1.5 transition cursor-pointer ${
        hovered ? "border-amber-300 bg-amber-50/30 shadow-xs" : "border-stone-100 bg-stone-50/70"
      }`}
    >
      {hovered && (
        <div
          role="tooltip"
          className="absolute bottom-full mb-2 right-0 left-0 sm:left-auto sm:w-80 z-40 rounded-xl bg-stone-900 text-white p-3.5 shadow-2xl border border-stone-700 text-[11px] leading-relaxed pointer-events-none"
        >
          <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-stone-700/80">
            <span className="font-bold text-white inline-flex items-center gap-1.5">
              <img
                src={getChannelIconSrc(result.channel)}
                alt=""
                className="w-3.5 h-3.5 object-contain rounded-xs"
              />
              Raio-X · {result.label}
            </span>
            <span className="font-mono font-bold text-emerald-300">{pct(result.netMarginPercent)}</span>
          </div>
          <p className="text-[10px] text-amber-200/90 mt-1 mb-2">{result.ruleNote}</p>
          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2 text-stone-200">
              <span>Preço de venda</span>
              <strong className="text-white tabular-nums">{money(result.effectivePrice)}</strong>
            </div>
            <div className="flex items-center justify-between gap-2 text-stone-300">
              <span>(-) Custo ({kitQty}× {money(unitCost)}{extraPackagingCost > 0 ? ` + emb.` : ""})</span>
              <span className="tabular-nums">-{money(merchandiseCost + extraPackagingCost)}</span>
            </div>
            <div className="flex items-center justify-between gap-2 text-stone-300">
              <span>(-) Comissão + Tray Hub ({pct(result.commissionPercent)})</span>
              <span className="tabular-nums">-{money(result.commissionAmount)}</span>
            </div>
            {result.fixedFeeAmount > 0 && (
              <div className="flex items-center justify-between gap-2 text-stone-300">
                <span>(-) Taxa fixa / envio</span>
                <span className="tabular-nums">-{money(result.fixedFeeAmount)}</span>
              </div>
            )}
            {result.shippingCost > 0 && (
              <div className="flex items-center justify-between gap-2 text-stone-300">
                <span>(-) Frete grátis obrigatório</span>
                <span className="tabular-nums">-{money(result.shippingCost)}</span>
              </div>
            )}
            <div className="flex items-center justify-between gap-2 text-stone-300">
              <span>(-) Imposto Simples ({pct(taxPercent)})</span>
              <span className="text-amber-300 tabular-nums">-{money(result.taxAmount)}</span>
            </div>
            {result.adsAmount > 0 && (
              <div className="flex items-center justify-between gap-2 text-stone-300">
                <span>(-) Verba Ads ({pct(adsPercent)})</span>
                <span className="tabular-nums">-{money(result.adsAmount)}</span>
              </div>
            )}
            <div className="pt-1.5 mt-1 border-t border-stone-700/80 flex items-center justify-between gap-2">
              <span className="font-semibold text-white">(=) Lucro limpo no bolso</span>
              <strong className={`text-xs tabular-nums ${result.netProfit >= 0 ? "text-emerald-400" : "text-rose-400"}`}>
                {money(result.netProfit)}
              </strong>
            </div>
            <div className="flex items-center justify-between gap-2 text-[10px] text-stone-400 pt-0.5">
              <span>Total retido: <strong className="text-amber-200">{money(result.totalDeductions)}</strong></span>
              <span>Empate: <strong className="text-stone-200">{money(result.breakEvenPrice)}</strong></span>
            </div>
          </div>
        </div>
      )}

      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <img
            src={getChannelIconSrc(result.channel)}
            alt={result.label}
            className="w-4 h-4 object-contain rounded-xs flex-shrink-0"
          />
          <span className="text-xs font-bold text-stone-900 whitespace-nowrap flex-shrink-0">
            {result.label}
          </span>
          <span className="text-[10px] text-stone-400 hidden sm:inline truncate">
            {result.ruleNote}
          </span>
        </div>
        <div className="flex items-center gap-2 flex-shrink-0">
          <strong
            className={`text-xs font-extrabold tabular-nums ${
              result.netProfit >= 0 ? "text-emerald-700" : "text-rose-700"
            }`}
          >
            {money(result.netProfit)}
          </strong>
          <span
            className={`text-[11px] font-bold px-2 py-0.5 rounded-full border tabular-nums ${badge.cls}`}
          >
            {pct(result.netMarginPercent)}
          </span>
        </div>
      </div>
      <div className="h-2 w-full rounded-full bg-stone-200/80 overflow-hidden">
        <div
          style={{ width: `${barWidth}%` }}
          className={`h-full rounded-full transition-all duration-300 ${badge.dot}`}
        />
      </div>
      {todayInfo && (
        <div className="pt-1.5 mt-1 border-t border-stone-200/70 flex items-center justify-between gap-2 flex-wrap text-[11px]">
          <span className="text-stone-600 tabular-nums">
            Hoje:{" "}
            <strong className="text-stone-900">{money(todayInfo.price)}</strong>{" "}
            <span className={todayIsLoss ? "text-rose-700 font-bold" : "text-stone-500"}>
              ({todayIsLoss ? "prejuízo " : "lucro "}
              {money(todayInfo.eval.netProfit)} · {pct(todayInfo.eval.netMarginPercent)})
            </span>
          </span>
          <span
            className={`text-[10px] font-bold px-2 py-0.5 rounded-full border tabular-nums ${
              todayIsLoss
                ? "bg-rose-100 text-rose-800 border-rose-300"
                : todayMeetsGoal
                ? "bg-emerald-100 text-emerald-800 border-emerald-300"
                : "bg-amber-100 text-amber-900 border-amber-300"
            }`}
          >
            {todayIsLoss
              ? `🚨 Prejuízo · Subir +${money(Math.abs(todayDiff))}`
              : todayMeetsGoal
              ? todayDiff > 0.5
                ? `✓ Na meta (+${money(todayDiff)})`
                : "✓ Na meta"
              : `↑ Subir +${money(Math.abs(todayDiff))}`}
          </span>
        </div>
      )}
    </div>
  );
}

/**
 * Calculadora Visual Simplificada de Precificação com Seletor de Produtos por Foto.
 *
 * @description
 * Projetada em largura integral (alinhada às demais abas do dashboard) e fluxo direto:
 * 1. Escolha um produto pela foto (Catálogo completo + 27 Coleções da Fábrica) ou crie um produto novo.
 * 2. Defina de forma transparente a meta da Loja Virtual e dos Marketplaces (ou teste um preço fixo).
 * 3. Compare na hora Loja Virtual, Preço Único Marketplaces, Grupo VIP e Atacado com tooltips explicativos.
 *
 * @param {PricingCalculatorClientProps} props - Produtos vendidos carregados no dashboard
 * @returns {JSX.Element} Interface completa de precificação
 * @since v3.8.0
 * @category Dashboard
 */
export function PricingCalculatorClient({
  catalogProducts,
  recentOrders = [],
}: PricingCalculatorClientProps) {
  const [mode, setMode] = useState<SimulatorMode>("discover");

  // Entrada essencial
  const [itemLabel, setItemLabel] = useState<string>("Lugar Americano Natal 5 (Kit 2 un)");
  const [isNewProductMode, setIsNewProductMode] = useState<boolean>(false);
  const [selectedImageUrl, setSelectedImageUrl] = useState<string | null>(null);
  const hasInitializedDefaultPhotoRef = useRef<boolean>(false);
  const [unitCost, setUnitCost] = useState<number>(15.2);
  const [kitQty, setKitQty] = useState<number>(2);
  const [extraPackagingCost, setExtraPackagingCost] = useState<number>(0);

  // Seletor visual com fotos (Combobox)
  const [pickerOpen, setPickerOpen] = useState<boolean>(false);
  const [pickerTab, setPickerTab] = useState<PickerTab>("catalog");
  const [pickerSearch, setPickerSearch] = useState<string>("");
  const [adminCatalogProducts, setAdminCatalogProducts] = useState<Product[]>([]);
  const pickerRef = useRef<HTMLDivElement>(null);

  // Meta única simplificada (aplicada igualmente ao Site e aos Marketplaces por padrão)
  const [goalMode, setGoalMode] = useState<PricingGoalMode>("margin");
  const [targetMargin, setTargetMargin] = useState<number>(30);
  const [useCustomSiteMargin, setUseCustomSiteMargin] = useState<boolean>(false);
  const [customSiteMargin, setCustomSiteMargin] = useState<number>(40);
  const [targetProfitBrl, setTargetProfitBrl] = useState<number>(25);
  const [roundingMode, setRoundingMode] = useState<RoundingMode>("90");

  // Preços manuais no modo "Testar um Preço"
  const [testSitePrice, setTestSitePrice] = useState<number>(59.9);
  const [testMarketplacePrice, setTestMarketplacePrice] = useState<number>(78.9);

  // Gaveta recolhida: Opções Avançadas e Guia Didático
  const [showAdvanced, setShowAdvanced] = useState<boolean>(false);
  const [showPricingGuide, setShowPricingGuide] = useState<boolean>(false);
  const [couponPercent, setCouponPercent] = useState<number>(0);
  const [adsPercent, setAdsPercent] = useState<number>(0);
  const [taxConfig, setTaxConfig] = useState<PricingTaxConfig>({ ...DEFAULT_PRICING_TAX_CONFIG });

  // Somador de confecção dentro de Opções Avançadas
  const [craftParts, setCraftParts] = useState({
    tecido: 8.3,
    bordado: 0.4,
    entretela: 1.0,
    etiqueta: 1.0,
    linha: 1.0,
    costura: 2.0,
    embalagem: 1.5,
  });

  // Referência de preços atuais por canal quando selecionado um produto existente do catálogo
  const [currentRefPrice, setCurrentRefPrice] = useState<{
    prices: ChannelCurrentPrices;
    refKitQty: number;
  } | null>(null);
  const [copiedSummary, setCopiedSummary] = useState<boolean>(false);

  // Carrega o catálogo completo do admin (/api/admin/produtos) para exibir fotos de todos os produtos
  useEffect(() => {
    let active = true;
    fetch("/api/admin/produtos")
      .then((res) => (res.ok ? res.json() : null))
      .then((json: { products?: Product[] } | null) => {
        if (active && Array.isArray(json?.products)) {
          setAdminCatalogProducts(json.products);
        }
      })
      .catch(() => {
        // Fallback gracioso: usa apenas os produtos já carregados pelo dashboard
      });
    return () => {
      active = false;
    };
  }, []);

  // Fecha o seletor visual ao clicar fora ou pressionar ESC
  useEffect(() => {
    if (!pickerOpen) return;
    const handleMouseDown = (event: MouseEvent) => {
      if (pickerRef.current && !pickerRef.current.contains(event.target as Node)) {
        setPickerOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setPickerOpen(false);
    };
    document.addEventListener("mousedown", handleMouseDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleMouseDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [pickerOpen]);

  // Índices de preços atuais por canal (marketplace_prices.json + pedidos reais recentes)
  const channelPriceLookup = useMemo(() => {
    const bySku = new Map<string, { prices: ChannelCurrentPrices; mktName?: string }>();
    const byCleanName = new Map<string, { prices: ChannelCurrentPrices; mktName?: string }>();

    for (const [rawSku, entry] of Object.entries(MARKETPLACE_PRICES_MAP)) {
      const skuKey = rawSku.toUpperCase().trim();
      const prices: ChannelCurrentPrices = {
        site: entry.channels?.site ?? entry.base_price,
        shopee: entry.channels?.shopee,
        mercadolivre: entry.channels?.mercadolivre,
        tiktok: entry.channels?.tiktok,
      };
      const record = { prices, mktName: entry.name };
      if (skuKey) bySku.set(skuKey, record);
      if (entry.name) {
        const clean = stripKitSuffix(normalizeText(entry.name));
        if (clean && !byCleanName.has(clean)) {
          byCleanName.set(clean, record);
        }
      }
    }

    // Enriquece com preços reais vendidos recentemente (útil principalmente para TikTok Shop e lançamentos)
    for (const order of recentOrders) {
      if ((order.status || "").toUpperCase().includes("CANCELADO")) continue;
      if (order.channel === "grupo_vip") continue;
      const chKey: keyof ChannelCurrentPrices = order.channel;
      for (const item of order.items || []) {
        const itemPrice = Number(item.price || 0);
        if (itemPrice <= 0) continue;
        const skuKey = (item.sku || "").toUpperCase().trim();
        const cleanName = stripKitSuffix(normalizeText(item.name || ""));

        if (skuKey) {
          const cur = bySku.get(skuKey) || { prices: {}, mktName: item.name };
          if (!cur.prices[chKey]) {
            cur.prices = { ...cur.prices, [chKey]: itemPrice };
          }
          bySku.set(skuKey, cur);
        }
        if (cleanName) {
          const cur = byCleanName.get(cleanName) || { prices: {}, mktName: item.name };
          if (!cur.prices[chKey]) {
            cur.prices = { ...cur.prices, [chKey]: itemPrice };
          }
          byCleanName.set(cleanName, cur);
        }
      }
    }

    return { bySku, byCleanName };
  }, [recentOrders]);

  // Consolida todos os produtos (catálogo admin + histórico vendido) com foto real, custo unitário e preços atuais por canal
  const visualCatalogItems = useMemo<VisualCatalogItem[]>(() => {
    const map = new Map<string, VisualCatalogItem>();

    const lookupPrices = (sku: string, name: string) => {
      const skuKey = sku.toUpperCase().trim();
      const bySkuHit = skuKey ? channelPriceLookup.bySku.get(skuKey) : undefined;
      if (bySkuHit) return bySkuHit;
      const cleanName = stripKitSuffix(normalizeText(name));
      return cleanName ? channelPriceLookup.byCleanName.get(cleanName) : undefined;
    };

    for (const p of adminCatalogProducts) {
      const cleanName = (p.name || "").replace(/<br\s*\/?>/gi, " - ").trim();
      const key = (p.sku || p.id || cleanName).toUpperCase();
      const img = p.image_url || p.editorial_image_url || p.gallery_urls?.[0] || null;
      const mktHit = lookupPrices(p.sku || "", cleanName);
      const nameKitQty = detectKitQtyFromText(cleanName);
      const mktKitQty = detectKitQtyFromText(mktHit?.mktName);
      const refKitQty = nameKitQty || mktKitQty || (p.kit_quantity && p.kit_quantity > 1 ? p.kit_quantity : 1);

      const costInfo = resolveExactProductCostDetails(
        cleanName,
        p.sku || "",
        0,
        Number(p.retail_price || 0),
      );
      const rawCost = Number((costInfo.cost || 0).toFixed(2));
      // Se o nome já especificava Kit N, o resolvedor já retornou o custo do kit completo -> normaliza para custo por peça
      const unitCost = nameKitQty && nameKitQty > 1 ? Number((rawCost / nameKitQty).toFixed(2)) : rawCost;

      const currentPrices: ChannelCurrentPrices = {
        site: mktHit?.prices.site ?? (p.retail_price != null && Number(p.retail_price) > 0 ? Number(p.retail_price) : undefined),
        shopee: mktHit?.prices.shopee,
        mercadolivre: mktHit?.prices.mercadolivre,
        tiktok: mktHit?.prices.tiktok,
      };

      map.set(key, {
        id: p.id,
        name: cleanName,
        sku: p.sku || "",
        collection: p.collection || p.category || "",
        imageUrl: img,
        unitCost,
        refKitQty,
        currentPrices,
        unitsSold: 0,
      });
    }

    for (const p of catalogProducts) {
      const cleanName = (p.name || "").replace(/<br\s*\/?>/gi, " - ").trim();
      const key = (p.sku || String(p.product_id)).toUpperCase();
      const soldTotalCost =
        p.units_sold > 0 && p.total_cost > 0
          ? Number((p.total_cost / p.units_sold).toFixed(2))
          : 0;
      const mktHit = lookupPrices(p.sku || "", cleanName);
      const nameKitQty = detectKitQtyFromText(cleanName) || detectKitQtyFromText(mktHit?.mktName) || 1;
      const soldPerPieceCost =
        soldTotalCost > 0 && nameKitQty > 1
          ? Number((soldTotalCost / nameKitQty).toFixed(2))
          : soldTotalCost;

      const existing = map.get(key);

      if (existing) {
        existing.unitsSold += p.units_sold;
        if (!existing.imageUrl && p.image_url) existing.imageUrl = p.image_url;
        if (soldPerPieceCost > 0 && existing.unitCost <= 0) existing.unitCost = soldPerPieceCost;
        if (!existing.currentPrices.site && p.base_price && p.base_price > 0) {
          existing.currentPrices.site = p.base_price;
        }
        if (mktHit?.prices.shopee && !existing.currentPrices.shopee) {
          existing.currentPrices.shopee = mktHit.prices.shopee;
        }
        if (mktHit?.prices.mercadolivre && !existing.currentPrices.mercadolivre) {
          existing.currentPrices.mercadolivre = mktHit.prices.mercadolivre;
        }
        if (mktHit?.prices.tiktok && !existing.currentPrices.tiktok) {
          existing.currentPrices.tiktok = mktHit.prices.tiktok;
        }
      } else {
        const currentPrices: ChannelCurrentPrices = {
          site: mktHit?.prices.site ?? (p.base_price && p.base_price > 0 ? p.base_price : undefined),
          shopee: mktHit?.prices.shopee,
          mercadolivre: mktHit?.prices.mercadolivre,
          tiktok: mktHit?.prices.tiktok,
        };
        const mainChNorm = (p.main_channel || "").toLowerCase();
        if (p.channel_listing_price && p.channel_listing_price > 0) {
          if (mainChNorm.includes("shopee") && !currentPrices.shopee) currentPrices.shopee = p.channel_listing_price;
          if (mainChNorm.includes("mercado") && !currentPrices.mercadolivre) currentPrices.mercadolivre = p.channel_listing_price;
          if (mainChNorm.includes("tiktok") && !currentPrices.tiktok) currentPrices.tiktok = p.channel_listing_price;
        }

        map.set(key, {
          id: String(p.product_id),
          name: cleanName,
          sku: p.sku || "",
          collection: p.main_channel || "",
          imageUrl: p.image_url || null,
          unitCost: soldPerPieceCost,
          refKitQty: nameKitQty,
          currentPrices,
          unitsSold: p.units_sold,
        });
      }
    }

    return Array.from(map.values()).sort((a, b) => {
      const aHasPhoto = a.imageUrl ? 1 : 0;
      const bHasPhoto = b.imageUrl ? 1 : 0;
      if (bHasPhoto !== aHasPhoto) return bHasPhoto - aHasPhoto;
      if (b.unitsSold !== a.unitsSold) return b.unitsSold - a.unitsSold;
      return a.name.localeCompare(b.name);
    });
  }, [adminCatalogProducts, catalogProducts, channelPriceLookup]);

  // Associa automaticamente fotos reais às 27 coleções da fábrica
  const collectionKeys = useMemo(() => Object.keys(SHEET_COSTS_CATALOG).sort(), []);
  const factoryCollectionPhotos = useMemo(() => {
    const photos: Record<string, string | null> = {};
    const itemsWithPhoto = visualCatalogItems.filter((i) => Boolean(i.imageUrl));

    for (const key of collectionKeys) {
      const normKey = normalizeText(SHEET_COSTS_CATALOG[key].title);
      const tokens = normKey.split(" ").filter((t) => t.length >= 3 || /^\d+$/.test(t));

      const bestMatch =
        itemsWithPhoto.find((item) => {
          const hay = normalizeText(`${item.name} ${item.collection}`);
          return hay.includes(normKey);
        }) ||
        itemsWithPhoto.find((item) => {
          const hay = normalizeText(`${item.name} ${item.collection}`);
          return tokens.length > 0 && tokens.every((tok) => hay.includes(tok));
        }) ||
        itemsWithPhoto.find((item) => {
          const hay = normalizeText(`${item.name} ${item.collection}`);
          return tokens.some((tok) => tok.length >= 4 && hay.includes(tok));
        });

      photos[key] = bestMatch?.imageUrl || null;
    }
    return photos;
  }, [collectionKeys, visualCatalogItems]);

  // Define a foto inicial do exemplo padrão APENAS uma única vez (nunca sobrescreve "+ Produto novo")
  useEffect(() => {
    if (!hasInitializedDefaultPhotoRef.current && factoryCollectionPhotos["NATAL 5"]) {
      hasInitializedDefaultPhotoRef.current = true;
      setSelectedImageUrl(factoryCollectionPhotos["NATAL 5"]);
    }
  }, [factoryCollectionPhotos]);

  const filteredCatalogList = useMemo(() => {
    const q = normalizeText(pickerSearch);
    if (!q) return visualCatalogItems.slice(0, 40);
    return visualCatalogItems
      .filter((item) => normalizeText(`${item.name} ${item.sku} ${item.collection}`).includes(q))
      .slice(0, 40);
  }, [visualCatalogItems, pickerSearch]);

  const filteredFactoryKeys = useMemo(() => {
    const q = normalizeText(pickerSearch);
    if (!q) return collectionKeys;
    return collectionKeys.filter((k) => normalizeText(SHEET_COSTS_CATALOG[k].title).includes(q));
  }, [collectionKeys, pickerSearch]);

  const totalCost = Number((Math.max(0, unitCost) * Math.max(1, kitQty)).toFixed(2));

  const effectiveSiteMargin = useCustomSiteMargin ? customSiteMargin : targetMargin;

  const simulationInput: PricingSimulationInput = useMemo(
    () => ({
      productCost: totalCost,
      extraPackagingCost: Math.max(0, extraPackagingCost),
      targetSiteMarginPercent: effectiveSiteMargin,
      targetMarketplaceMarginPercent: targetMargin,
      targetProfitBrl,
      goalMode,
      couponPercent,
      adsPercent,
      roundingMode,
      config: taxConfig,
    }),
    [
      totalCost,
      extraPackagingCost,
      effectiveSiteMargin,
      targetMargin,
      targetProfitBrl,
      goalMode,
      couponPercent,
      adsPercent,
      roundingMode,
      taxConfig,
    ],
  );

  const customPrices = useMemo(() => {
    if (mode !== "reverse") return undefined;
    return {
      site: testSitePrice,
      promo: Number((testSitePrice * (1 - taxConfig.vipDiscountPercent / 100)).toFixed(2)),
      atacado: Number((testSitePrice * (1 - taxConfig.atacadoDiscountPercent / 100)).toFixed(2)),
      shopee: testMarketplacePrice,
      mercadolivre: testMarketplacePrice,
      tiktok: testMarketplacePrice,
    };
  }, [mode, testSitePrice, testMarketplacePrice, taxConfig.vipDiscountPercent, taxConfig.atacadoDiscountPercent]);

  const simulation = useMemo(
    () => runOmnichannelSimulation(simulationInput, customPrices),
    [simulationInput, customPrices],
  );

  const siteResult = simulation.channels.find((c) => c.channel === "site")!;
  const vipResult = simulation.channels.find((c) => c.channel === "promo")!;
  const atacadoResult = simulation.channels.find((c) => c.channel === "atacado")!;
  const unified = simulation.unifiedMarketplace;
  const limitingMarketplaceResult =
    unified.results.find((r) => r.label === unified.limitingChannelLabel) || unified.results[1] || unified.results[0];
  const mlAlert = mode === "reverse" ? simulation.mlTrapAlert : unified.mlTrapAlert || simulation.mlTrapAlert;
  const shopeeAlert =
    mode === "reverse" ? simulation.shopeeTrapAlert : unified.shopeeTrapAlert || simulation.shopeeTrapAlert;

  const siteSavingsVsMkt = Number((unified.unifiedPrice - siteResult.suggestedPrice).toFixed(2));
  const siteBadge = getHealthBadge(siteResult.health);

  const isRefKitAligned = Boolean(currentRefPrice && currentRefPrice.refKitQty === kitQty);
  const siteTodayPrice = currentRefPrice?.prices.site;
  const siteTodayEval = useMemo(() => {
    if (!isRefKitAligned || !siteTodayPrice || siteTodayPrice <= 0) return null;
    return evaluateChannelPrice("site", siteTodayPrice, simulationInput);
  }, [isRefKitAligned, siteTodayPrice, simulationInput]);

  const marketplaceTodayEvals = useMemo(() => {
    const out: Partial<Record<"shopee" | "mercadolivre" | "tiktok", { price: number; eval: ChannelSimulationResult }>> = {};
    if (!isRefKitAligned || !currentRefPrice) return out;
    for (const ch of ["shopee", "mercadolivre", "tiktok"] as const) {
      const p = currentRefPrice.prices[ch];
      if (p && p > 0) {
        out[ch] = {
          price: p,
          eval: evaluateChannelPrice(ch, p, simulationInput),
        };
      }
    }
    return out;
  }, [isRefKitAligned, currentRefPrice, simulationInput]);

  const hasAnyMarketplaceRefPrice = Boolean(
    currentRefPrice?.prices.shopee ||
      currentRefPrice?.prices.mercadolivre ||
      currentRefPrice?.prices.tiktok,
  );

  const handleTestCurrentPrices = () => {
    if (!currentRefPrice) return;
    if (currentRefPrice.prices.site && currentRefPrice.prices.site > 0) {
      setTestSitePrice(Number(currentRefPrice.prices.site.toFixed(2)));
    } else {
      setTestSitePrice(siteResult.suggestedPrice);
    }
    const mktRef =
      currentRefPrice.prices.shopee ||
      currentRefPrice.prices.mercadolivre ||
      currentRefPrice.prices.tiktok;
    if (mktRef && mktRef > 0) {
      setTestMarketplacePrice(Number(mktRef.toFixed(2)));
    } else {
      setTestMarketplacePrice(unified.unifiedPrice);
    }
    setMode("reverse");
  };
  const craftSum = Number(
    (
      craftParts.tecido +
      craftParts.bordado +
      craftParts.entretela +
      craftParts.etiqueta +
      craftParts.linha +
      craftParts.costura +
      craftParts.embalagem
    ).toFixed(2),
  );

  const selectCatalogItem = (item: VisualCatalogItem) => {
    hasInitializedDefaultPhotoRef.current = true;
    setIsNewProductMode(false);
    setItemLabel(item.name);
    setSelectedImageUrl(item.imageUrl);
    setUnitCost(item.unitCost);
    setKitQty(item.refKitQty);

    const hasAnyPrice = Boolean(
      item.currentPrices.site ||
        item.currentPrices.shopee ||
        item.currentPrices.mercadolivre ||
        item.currentPrices.tiktok,
    );
    setCurrentRefPrice(
      hasAnyPrice
        ? {
            prices: item.currentPrices,
            refKitQty: item.refKitQty,
          }
        : null,
    );

    if (item.currentPrices.site && item.currentPrices.site > 0) {
      setTestSitePrice(Number(item.currentPrices.site.toFixed(2)));
    }
    const mktRef =
      item.currentPrices.shopee ||
      item.currentPrices.mercadolivre ||
      item.currentPrices.tiktok;
    if (mktRef && mktRef > 0) {
      setTestMarketplacePrice(Number(mktRef.toFixed(2)));
    }
    setPickerOpen(false);
  };

  const selectFactoryItem = (colKey: string, piece: "la" | "gn" | "pg" | "kit6") => {
    const col = SHEET_COSTS_CATALOG[colKey];
    if (!col) return;
    hasInitializedDefaultPhotoRef.current = true;
    setIsNewProductMode(false);
    setSelectedImageUrl(factoryCollectionPhotos[colKey] || null);
    setCurrentRefPrice(null);
    if (piece === "la") {
      setItemLabel(`Lugar Americano ${col.title}`);
      setUnitCost(col.lugar_americano.unit);
      setKitQty(2);
    } else if (piece === "gn") {
      setItemLabel(`Guardanapo ${col.title}`);
      setUnitCost(col.guardanapo.unit);
      setKitQty(2);
    } else if (piece === "pg") {
      setItemLabel(`Porta Guardanapo ${col.title}`);
      setUnitCost(col.porta_guardanapo.unit);
      setKitQty(2);
    } else {
      setItemLabel(`Kit Completo 6 Peças — ${col.title}`);
      setUnitCost(col.kit_completo_6pecas);
      setKitQty(1);
    }
    setPickerOpen(false);
  };

  const startNewProduct = () => {
    hasInitializedDefaultPhotoRef.current = true;
    setIsNewProductMode(true);
    setItemLabel("Produto Novo");
    setSelectedImageUrl(null);
    setCurrentRefPrice(null);
    setUnitCost(15);
    setKitQty(1);
    setPickerOpen(false);
  };

  const handleCopyPrices = () => {
    const unitInfoSite = kitQty > 1 ? ` (${money(siteResult.suggestedPrice / kitQty)}/peça)` : "";
    const unitInfoMkt = kitQty > 1 ? ` (${money(unified.unifiedPrice / kitQty)}/peça)` : "";
    const summary = [
      `🏷️ *Preços Planejados — ${itemLabel}*`,
      `Custo: ${money(totalCost + extraPackagingCost)} (${kitQty === 1 ? "1 un" : `Kit ${kitQty} un`})`,
      ``,
      `🛒 *Loja Virtual (Site):* ${money(siteResult.suggestedPrice)}${unitInfoSite} → Lucro ${money(siteResult.netProfit)} (${pct(siteResult.netMarginPercent)})`,
      siteSavingsVsMkt > 1 ? `   ✨ ${money(siteSavingsVsMkt)} mais barato para o cliente do que nos marketplaces` : null,
      `🛍️ *Marketplaces (Preço Único):* ${money(unified.unifiedPrice)}${unitInfoMkt}`,
      ...unified.results.map((r) => `  • ${r.label}: sobra ${money(r.netProfit)} (${pct(r.netMarginPercent)})`),
      ``,
      `⭐ *Grupo VIP (${taxConfig.vipDiscountPercent}% OFF):* ${money(vipResult.suggestedPrice)} (${pct(vipResult.netMarginPercent)})`,
      `📦 *Atacado (${taxConfig.atacadoDiscountPercent}% OFF):* ${money(atacadoResult.suggestedPrice)} (${pct(atacadoResult.netMarginPercent)})`,
    ]
      .filter((line): line is string => line !== null)
      .join("\n");

    if (typeof navigator !== "undefined" && navigator.clipboard) {
      navigator.clipboard.writeText(summary).then(() => {
        setCopiedSummary(true);
        setTimeout(() => setCopiedSummary(false), 2500);
      });
    }
  };

  const hasActiveAdvanced =
    useCustomSiteMargin ||
    couponPercent > 0 ||
    adsPercent > 0 ||
    extraPackagingCost > 0 ||
    taxConfig.siteSubsidizedShipping > 0;

  const effectiveTotalCost = Math.max(0, totalCost + extraPackagingCost);
  const siteMarkupFactor =
    effectiveTotalCost > 0 ? siteResult.suggestedPrice / effectiveTotalCost : 0;
  const mktMarkupFactor =
    effectiveTotalCost > 0 ? unified.unifiedPrice / effectiveTotalCost : 0;
  const shopeeLiveResult =
    unified.results.find((r) => r.channel === "shopee") ?? unified.results[0];

  return (
    <div className="space-y-6">
      {/* BLOCO 1: ENTRADA SIMPLIFICADA COM SELETOR VISUAL POR FOTO */}
      <section className="bg-white rounded-2xl border border-stone-200/90 shadow-xs p-5 sm:p-6 space-y-5">
        {/* Topo enxuto */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pb-4 border-b border-stone-100">
          <div>
            <h2 className="text-lg font-extrabold text-stone-900 tracking-tight">
              Calculadora de Preços
            </h2>
            <p className="text-xs text-stone-500 mt-0.5">
              Escolha o produto pela foto ou simule um produto novo — o painel calcula o preço seguro para cada canal.
            </p>
          </div>

          <div className="flex items-center gap-2 flex-wrap self-start lg:self-auto">
            <button
              type="button"
              onClick={() => setShowPricingGuide((prev) => !prev)}
              className={`text-xs font-semibold px-3 py-2 rounded-xl transition inline-flex items-center gap-1.5 cursor-pointer active:scale-[0.98] border ${
                showPricingGuide
                  ? "bg-amber-50 text-amber-950 border-amber-300 font-bold"
                  : "bg-stone-50 hover:bg-stone-100 text-stone-600 border-stone-200"
              }`}
              title="Entenda a diferença entre Margem Líquida e Markup e como precificar corretamente"
            >
              <span>{showPricingGuide ? "Ocultar Guia" : "Guia: Margem vs. Markup"}</span>
            </button>

            <div className="inline-flex items-center bg-stone-100 p-1 rounded-xl border border-stone-200 text-xs font-semibold">
              <button
                type="button"
                onClick={() => setMode("discover")}
                className={`px-3.5 py-1.5 rounded-lg transition cursor-pointer ${
                  mode === "discover"
                    ? "bg-amber-950 text-white shadow-2xs font-bold"
                    : "text-stone-600 hover:text-stone-900"
                }`}
              >
                Calcular Preço Ideal
              </button>
              <button
                type="button"
                onClick={() => {
                  setTestSitePrice(siteResult.suggestedPrice);
                  setTestMarketplacePrice(unified.unifiedPrice);
                  setMode("reverse");
                }}
                className={`px-3.5 py-1.5 rounded-lg transition cursor-pointer ${
                  mode === "reverse"
                    ? "bg-amber-950 text-white shadow-2xs font-bold"
                    : "text-stone-600 hover:text-stone-900"
                }`}
              >
                Testar um Preço
              </button>
            </div>
          </div>
        </div>

        {/* GUIA PRÁTICO RECOLHÍVEL: MARGEM VS. MARKUP & COMO PRECIFICAR */}
        {showPricingGuide && (
          <div className="p-4 sm:p-5 bg-gradient-to-br from-amber-50/90 via-stone-50 to-white rounded-2xl border border-amber-200/80 shadow-xs space-y-4">
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-amber-200/60">
              <div>
                <h3 className="text-sm font-extrabold text-amber-950">
                  Guia Prático: Margem vs. Markup &amp; Precificação Correta
                </h3>
                <p className="text-[11px] text-stone-600 mt-0.5">
                  Entenda por que multiplicar o custo não é a mesma coisa que garantir margem líquida nos marketplaces.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowPricingGuide(false)}
                className="text-xs text-stone-500 hover:text-stone-800 font-bold cursor-pointer whitespace-nowrap"
              >
                ✕ Fechar
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
              {/* Card 1: Margem vs Markup com exemplo real ao vivo */}
              <div className="bg-white p-4 rounded-xl border border-stone-200 shadow-2xs space-y-2">
                <div className="font-extrabold text-stone-900 text-xs">
                  1. Qual a diferença entre Markup e Margem?
                </div>
                <div className="text-[11px] text-stone-600 space-y-1.5 leading-relaxed">
                  <p>
                    <strong className="text-stone-900">Markup (sobre o custo):</strong> quantas vezes você multiplica o custo de fábrica para chegar no preço de venda (<em>Preço ÷ Custo</em>).
                  </p>
                  <p>
                    <strong className="text-emerald-800">Margem Líquida (sobre a venda):</strong> quanto sobra limpo no seu bolso de cada R$ 100 vendidos após descontar custo, comissão, taxa fixa e imposto (<em>Lucro ÷ Preço</em>).
                  </p>
                  {effectiveTotalCost > 0 && shopeeLiveResult && (
                    <div className="mt-2 p-2.5 rounded-lg bg-amber-50/80 border border-amber-200/80 text-amber-950 space-y-1 tabular-nums">
                      <div className="font-bold text-[10px] uppercase tracking-wider text-amber-900">
                        Exemplo ao vivo ({itemLabel})
                      </div>
                      <div>
                        Custo <strong>{money(effectiveTotalCost)}</strong> → Marketplace{" "}
                        <strong>{money(unified.unifiedPrice)}</strong>
                      </div>
                      <div>
                        • Markup: <strong>{mktMarkupFactor.toFixed(2).replace(".", ",")}x</strong>{" "}
                        <span className="text-stone-600">(+{Math.round((mktMarkupFactor - 1) * 100)}% sobre o custo)</span>
                      </div>
                      <div>
                        • Margem real na Shopee:{" "}
                        <strong className="text-emerald-800">{pct(shopeeLiveResult.netMarginPercent)}</strong>{" "}
                        <span className="text-stone-600">({money(shopeeLiveResult.netProfit)} limpos)</span>
                      </div>
                    </div>
                  )}
                  <p className="text-[10px] text-rose-800 font-medium pt-0.5">
                    ⚠️ Erro clássico: dobrar o custo (Markup 2,0x) NÃO gera 50% de lucro no marketplace — com 20% de taxa Shopee + R$ 4,50 fixa, sobra menos de 25%!
                  </p>
                </div>
              </div>

              {/* Card 2: 4 Passos da Precificação Correta */}
              <div className="bg-white p-4 rounded-xl border border-stone-200 shadow-2xs space-y-2">
                <div className="font-extrabold text-stone-900 text-xs">
                  2. Os 4 passos para precificar sem perder dinheiro
                </div>
                <ol className="text-[11px] text-stone-600 space-y-1.5 leading-relaxed list-decimal pl-4">
                  <li>
                    <strong className="text-stone-900">Some o custo real completo:</strong> tecido, bordado, entretela, etiqueta, linha, costura e embalagem (use o Somador em <em>Opções Avançadas</em>).
                  </li>
                  <li>
                    <strong className="text-stone-900">Venda em Kits (2, 4 ou 6 un):</strong> a taxa fixa (R$ 4,50 Shopee / R$ 6,00 ML) é cobrada <strong>1 única vez por anúncio</strong>, aumentando muito sua margem.
                  </li>
                  <li>
                    <strong className="text-stone-900">Calcule por divisão, não por multiplicação:</strong>{" "}
                    <span className="font-mono text-[10px] bg-stone-100 px-1 py-0.5 rounded text-stone-800">
                      (Custo + Taxa Fixa) ÷ (1 − %Taxas − %Margem)
                    </span>{" "}
                    — a calculadora já faz isso sozinha.
                  </li>
                  <li>
                    <strong className="text-stone-900">Atenção ao degrau dos R$ 79 no ML:</strong> entre R$ 79 e R$ 95 o frete grátis obrigatório pode derrubar seu lucro — sempre verifique o alerta automático.
                  </li>
                </ol>
              </div>

              {/* Card 3: Semáforo e Estratégia por Canal */}
              <div className="bg-white p-4 rounded-xl border border-stone-200 shadow-2xs space-y-2">
                <div className="font-extrabold text-stone-900 text-xs">
                  3. Como ler o Semáforo e escolher sua meta
                </div>
                <div className="text-[11px] text-stone-600 space-y-2 leading-relaxed">
                  <div className="flex items-start gap-2">
                    <span className="mt-1 w-2 h-2 rounded-full bg-emerald-500 flex-shrink-0" />
                    <div>
                      <strong className="text-emerald-800">Verde (≥ 30%):</strong> margem saudável, com folga para investir em Shopee/Meta Ads e cupons sazonais.
                    </div>
                  </div>
                  <div className="flex items-start gap-2">
                    <span className="mt-1 w-2 h-2 rounded-full bg-amber-500 flex-shrink-0" />
                    <div>
                      <strong className="text-amber-900">Amarelo (20% a 29,9%):</strong> preço competitivo para ganhar tração; limite cupons e monitore o ROAS de Ads.
                    </div>
                  </div>
                  <div className="flex items-start gap-2">
                    <span className="mt-1 w-2 h-2 rounded-full bg-rose-500 flex-shrink-0" />
                    <div>
                      <strong className="text-rose-800">Vermelho (&lt; 20%):</strong> zona de risco — qualquer devolução ou clique pago pode virar prejuízo.
                    </div>
                  </div>
                  <div className="pt-1.5 border-t border-stone-100 text-[10px] text-stone-500">
                    <strong>Dica Site vs. Marketplaces:</strong> como o Site paga ~5% de taxa (contra ~20% nos marketplaces), você consegue vender mais barato no Site mantendo o mesmo lucro no bolso.
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Linha 1: Seletor Visual com Foto + Custo + Kit */}
        <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-end">
          {/* Seletor Visual com Miniatura (Foto) */}
          <div className="md:col-span-5 relative" ref={pickerRef}>
            <div className="flex items-center justify-between gap-2 mb-1.5">
              <span className="text-[11px] font-bold uppercase tracking-wider text-stone-500">
                Produto (escolha pela foto)
              </span>
              {isNewProductMode && (
                <span className="text-[10px] font-bold text-amber-800 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-full">
                  Simulação Livre
                </span>
              )}
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setPickerOpen((prev) => !prev)}
                className={`flex-1 flex items-center justify-between gap-3 bg-stone-50 hover:bg-white border rounded-xl px-2.5 py-1.5 text-left transition cursor-pointer min-h-[48px] min-w-0 ${
                  pickerOpen
                    ? "border-amber-950 ring-2 ring-amber-950/15 bg-white"
                    : "border-stone-300"
                }`}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <ProductThumb
                    src={selectedImageUrl}
                    alt={itemLabel}
                    sizeClass="w-9 h-9"
                    isNewProduct={isNewProductMode}
                  />
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-stone-900 truncate">{itemLabel}</div>
                    <div className="text-[10px] text-stone-500 font-medium">
                      Custo base {money(unitCost)}/un · clique para trocar
                    </div>
                  </div>
                </div>
                <span className="text-[10px] text-stone-400 flex-shrink-0 pr-1">
                  {pickerOpen ? "▲" : "▼"}
                </span>
              </button>
            </div>

            {/* Campo discreto para nomear o lançamento quando estiver em "+ Produto novo" */}
            {isNewProductMode && (
              <input
                type="text"
                value={itemLabel}
                onChange={(e) => setItemLabel(e.target.value)}
                placeholder="Digite o nome do novo produto (ex: Sousplat Linho)"
                className="mt-2 w-full text-xs font-semibold bg-amber-50/40 focus:bg-white border border-amber-200 rounded-lg px-3 py-1.5 text-stone-800 placeholder:text-stone-400 focus:outline-none focus:ring-1 focus:ring-amber-950"
              />
            )}

            {/* Painel Dropdown Visual com Fotos */}
            {pickerOpen && (
              <div className="absolute left-0 top-full mt-2 w-full sm:w-[460px] bg-white rounded-2xl shadow-2xl border border-stone-200 z-50 overflow-hidden">
                <div className="p-3 bg-stone-50 border-b border-stone-200 space-y-2.5">
                  <input
                    type="text"
                    autoFocus
                    placeholder="🔍 Buscar produto, coleção ou SKU..."
                    value={pickerSearch}
                    onChange={(e) => setPickerSearch(e.target.value)}
                    className="w-full text-xs bg-white border border-stone-300 rounded-xl px-3 py-2 text-stone-900 placeholder:text-stone-400 focus:outline-none focus:ring-1 focus:ring-amber-950"
                  />
                  <div className="flex items-center justify-between gap-1.5">
                    <div className="inline-flex bg-stone-200/70 p-0.5 rounded-lg text-[11px] font-bold">
                      <button
                        type="button"
                        onClick={() => setPickerTab("catalog")}
                        className={`px-2.5 py-1 rounded-md transition cursor-pointer ${
                          pickerTab === "catalog"
                            ? "bg-white text-stone-900 shadow-2xs"
                            : "text-stone-600 hover:text-stone-900"
                        }`}
                      >
                        📦 Catálogo ({visualCatalogItems.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => setPickerTab("factory")}
                        className={`px-2.5 py-1 rounded-md transition cursor-pointer ${
                          pickerTab === "factory"
                            ? "bg-white text-stone-900 shadow-2xs"
                            : "text-stone-600 hover:text-stone-900"
                        }`}
                      >
                        🧵 Fábrica (27)
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={startNewProduct}
                      className="text-[11px] font-bold text-amber-900 hover:underline cursor-pointer"
                    >
                      ✨ + Produto novo
                    </button>
                  </div>
                </div>

                <div className="max-h-80 overflow-y-auto divide-y divide-stone-100">
                  {pickerTab === "catalog" ? (
                    filteredCatalogList.length > 0 ? (
                      filteredCatalogList.map((item) => (
                        <button
                          key={`${item.sku}-${item.id}`}
                          type="button"
                          onClick={() => selectCatalogItem(item)}
                          className="w-full px-3 py-2.5 hover:bg-amber-50/70 transition flex items-center justify-between gap-3 text-left cursor-pointer"
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <ProductThumb src={item.imageUrl} alt={item.name} sizeClass="w-12 h-12" />
                            <div className="min-w-0">
                              <div className="text-xs font-bold text-stone-900 line-clamp-2 leading-snug">
                                {item.name}
                              </div>
                              <div className="text-[10px] text-stone-500 mt-0.5 flex items-center gap-2 flex-wrap">
                                {item.sku && <span className="font-mono">{item.sku}</span>}
                                {item.refKitQty > 1 && (
                                  <span className="bg-stone-100 text-stone-700 font-semibold px-1.5 py-0.2 rounded">
                                    Kit {item.refKitQty}
                                  </span>
                                )}
                                {item.currentPrices.site ? (
                                  <span className="text-sky-700 font-semibold">
                                    Site: {money(item.currentPrices.site)}
                                  </span>
                                ) : null}
                                {item.currentPrices.shopee ? (
                                  <span className="text-orange-700 font-semibold">
                                    Shopee: {money(item.currentPrices.shopee)}
                                  </span>
                                ) : null}
                              </div>
                            </div>
                          </div>
                          <div className="text-right flex-shrink-0">
                            <div className="text-xs font-extrabold text-stone-900 font-mono">
                              {item.unitCost > 0 ? money(item.unitCost) : "Informar"}
                            </div>
                            <div className="text-[10px] text-stone-400">custo</div>
                          </div>
                        </button>
                      ))
                    ) : (
                      <p className="text-xs text-stone-400 text-center py-8">
                        Nenhum produto encontrado para &ldquo;{pickerSearch}&rdquo;.
                      </p>
                    )
                  ) : filteredFactoryKeys.length > 0 ? (
                    filteredFactoryKeys.map((key) => {
                      const col = SHEET_COSTS_CATALOG[key];
                      const colPhoto = factoryCollectionPhotos[key] || null;
                      return (
                        <div key={key} className="px-3 py-2.5 hover:bg-stone-50 transition space-y-2">
                          <div className="flex items-center gap-3">
                            <ProductThumb src={colPhoto} alt={col.title} sizeClass="w-11 h-11" />
                            <div className="min-w-0 flex-1">
                              <div className="text-xs font-extrabold text-stone-900 truncate">
                                {col.title}
                              </div>
                              <div className="flex flex-wrap gap-1 mt-1">
                                <button
                                  type="button"
                                  onClick={() => selectFactoryItem(key, "la")}
                                  className="text-[10px] font-bold px-2 py-0.5 rounded-md bg-amber-50 hover:bg-amber-200 text-amber-950 border border-amber-200 cursor-pointer"
                                >
                                  LA {money(col.lugar_americano.unit)}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => selectFactoryItem(key, "gn")}
                                  className="text-[10px] font-bold px-2 py-0.5 rounded-md bg-stone-100 hover:bg-stone-200 text-stone-800 border border-stone-200 cursor-pointer"
                                >
                                  Guard. {money(col.guardanapo.unit)}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => selectFactoryItem(key, "pg")}
                                  className="text-[10px] font-bold px-2 py-0.5 rounded-md bg-stone-100 hover:bg-stone-200 text-stone-800 border border-stone-200 cursor-pointer"
                                >
                                  P.G. {money(col.porta_guardanapo.unit)}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => selectFactoryItem(key, "kit6")}
                                  className="text-[10px] font-bold px-2 py-0.5 rounded-md bg-emerald-50 hover:bg-emerald-200 text-emerald-900 border border-emerald-200 cursor-pointer"
                                >
                                  Kit 6pç {money(col.kit_completo_6pecas)}
                                </button>
                              </div>
                            </div>
                          </div>
                        </div>
                      );
                    })
                  ) : (
                    <p className="text-xs text-stone-400 text-center py-8">
                      Nenhuma coleção encontrada.
                    </p>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Custo Unitário com prefixo R$ */}
          <label className="md:col-span-3 block">
            <span className="text-[11px] font-bold uppercase tracking-wider text-stone-500 flex items-center gap-1.5 mb-1.5">
              <span>Custo da Peça</span>
              <InfoTooltip text="Custo de fabricação (tecido, bordado, costura e embalagem) ou custo de compra de 1 unidade." />
            </span>
            <div className="relative flex items-center">
              <span className="absolute left-3.5 text-xs font-bold text-stone-500 pointer-events-none">
                R$
              </span>
              <input
                type="number"
                step="0.10"
                min="0"
                value={unitCost}
                onChange={(e) => {
                  setUnitCost(Math.max(0, Number(e.target.value)));
                  setCurrentRefPrice(null);
                }}
                className="w-full text-base font-extrabold font-mono bg-amber-50/60 border border-amber-300 rounded-xl pl-10 pr-3.5 py-2.5 text-stone-900 focus:bg-white focus:outline-none focus:ring-2 focus:ring-amber-950/20 min-h-[48px]"
              />
            </div>
          </label>

          {/* Montar Kit */}
          <div className="md:col-span-4">
            <div className="flex items-center justify-between mb-1.5">
              <span className="text-[11px] font-bold uppercase tracking-wider text-stone-500 inline-flex items-center gap-1.5">
                <span>Quantidade no Anúncio</span>
                <InfoTooltip
                  align="right"
                  text="Ao vender um kit (2, 4 ou 6 peças) em um único anúncio, você paga a taxa fixa da Shopee/ML apenas 1 vez, aumentando sua margem de lucro."
                />
              </span>
              <span className="text-[11px] font-bold text-stone-700 font-mono">
                Total: {money(totalCost)}
              </span>
            </div>
            <div className="grid grid-cols-4 gap-1.5">
              {[1, 2, 4, 6].map((q) => (
                <button
                  key={q}
                  type="button"
                  onClick={() => setKitQty(q)}
                  className={`py-2.5 min-h-[48px] rounded-xl text-xs font-bold border transition cursor-pointer ${
                    kitQty === q
                      ? "bg-stone-900 text-white border-stone-900 shadow-2xs"
                      : "bg-stone-50 text-stone-700 border-stone-200 hover:bg-stone-100"
                  }`}
                >
                  {q === 1 ? "1 un" : `Kit ${q}`}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Linha 2: Meta única simplificada (aplicada igualmente no Site e Marketplaces) OU Preços para testar */}
        <div className="pt-4 border-t border-stone-100">
          {mode === "discover" ? (
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div className="flex-1 space-y-2">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className="text-xs font-bold text-stone-800 inline-flex items-center gap-1.5 flex-wrap">
                    <span>
                      {goalMode === "margin"
                        ? "Quanto de margem limpa você quer garantir?"
                        : "Quanto de lucro limpo (R$) quer receber por venda?"}
                    </span>
                    <InfoTooltip
                      align="left"
                      text="Esta porcentagem é aplicada igualmente na Loja Virtual e nos Marketplaces. Se quiser definir uma margem exclusiva para o Site, ative em Opções Avançadas."
                    />
                    {goalMode === "margin" && useCustomSiteMargin && (
                      <button
                        type="button"
                        onClick={() => setShowAdvanced(true)}
                        className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-sky-50 text-sky-800 border border-sky-200 hover:bg-sky-100 transition cursor-pointer"
                      >
                        Site personalizado: {customSiteMargin}%
                      </button>
                    )}
                  </span>
                  <button
                    type="button"
                    onClick={() => setGoalMode(goalMode === "margin" ? "profit" : "margin")}
                    className="text-xs font-semibold text-amber-900 hover:underline cursor-pointer"
                  >
                    {goalMode === "margin" ? "Prefiro definir em R$" : "Prefiro definir em %"}
                  </button>
                </div>

                {goalMode === "margin" ? (
                  <div className="flex items-center gap-4">
                    <input
                      type="range"
                      min="15"
                      max="45"
                      step="1"
                      value={targetMargin}
                      onChange={(e) => setTargetMargin(Number(e.target.value))}
                      className="flex-1 accent-emerald-700 cursor-pointer"
                    />
                    <span className="text-lg font-extrabold text-emerald-700 font-mono w-14 text-right tabular-nums">
                      {targetMargin}%
                    </span>
                  </div>
                ) : (
                  <div className="flex items-center gap-2.5 flex-wrap">
                    <div className="relative flex items-center">
                      <span className="absolute left-3.5 text-xs font-bold text-emerald-700 pointer-events-none">
                        R$
                      </span>
                      <input
                        type="number"
                        step="1"
                        min="1"
                        value={targetProfitBrl}
                        onChange={(e) => setTargetProfitBrl(Math.max(0, Number(e.target.value)))}
                        className="w-36 text-base font-extrabold font-mono bg-emerald-50/60 border border-emerald-300 rounded-xl pl-10 pr-3 py-2 text-emerald-950 focus:bg-white focus:outline-none"
                      />
                    </div>
                    <span className="text-xs text-stone-500">
                      limpos no bolso por venda (tanto no Site quanto no canal mais caro dos marketplaces)
                    </span>
                  </div>
                )}
              </div>

              {goalMode === "margin" && (
                <div className="flex items-center gap-2 flex-wrap">
                  {[
                    { value: 25, label: "25% Competitivo" },
                    { value: 30, label: "30% Ideal" },
                    { value: 35, label: "35% Alto" },
                  ].map((preset) => (
                    <button
                      key={preset.value}
                      type="button"
                      onClick={() => setTargetMargin(preset.value)}
                      className={`text-xs font-bold px-3.5 py-2.5 rounded-xl border transition cursor-pointer whitespace-nowrap ${
                        targetMargin === preset.value
                          ? "bg-emerald-700 text-white border-emerald-700 shadow-2xs"
                          : "bg-white text-stone-700 border-stone-200 hover:bg-stone-50"
                      }`}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <label className="block">
                <span className="text-xs font-bold text-stone-700 block mb-1.5">
                  Preço que quero testar no Site
                </span>
                <div className="relative flex items-center">
                  <span className="absolute left-3.5 text-xs font-bold text-sky-700 pointer-events-none">
                    R$
                  </span>
                  <input
                    type="number"
                    step="0.10"
                    min="0"
                    value={testSitePrice}
                    onChange={(e) => setTestSitePrice(Math.max(0, Number(e.target.value)))}
                    className="w-full text-lg font-extrabold font-mono tabular-nums bg-sky-50/50 border border-sky-300 rounded-xl pl-10 pr-4 py-2.5 text-sky-950 focus:bg-white focus:outline-none focus:ring-2 focus:ring-sky-500/20"
                  />
                </div>
              </label>
              <label className="block">
                <span className="text-xs font-bold text-stone-700 block mb-1.5">
                  Preço que quero testar nos Marketplaces
                </span>
                <div className="relative flex items-center">
                  <span className="absolute left-3.5 text-xs font-bold text-amber-800 pointer-events-none">
                    R$
                  </span>
                  <input
                    type="number"
                    step="0.10"
                    min="0"
                    value={testMarketplacePrice}
                    onChange={(e) => setTestMarketplacePrice(Math.max(0, Number(e.target.value)))}
                    className="w-full text-lg font-extrabold font-mono tabular-nums bg-amber-50/50 border border-amber-300 rounded-xl pl-10 pr-4 py-2.5 text-amber-950 focus:bg-white focus:outline-none focus:ring-2 focus:ring-amber-950/15"
                  />
                </div>
              </label>
            </div>
          )}
        </div>
      </section>

      {/* ALERTA AUTOMÁTICO DA ARMADILHA DOS R$ 79 NO MERCADO LIVRE */}
      {mlAlert && (
        <div className="bg-amber-50 border border-amber-300 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="text-xs text-amber-950 leading-relaxed">
            <strong>💡 Dica do Mercado Livre (regra dos R$ 79):</strong> Vendendo a{" "}
            <strong>{money(mlAlert.currentPrice)}</strong>, o frete grátis obrigatório derruba seu lucro para{" "}
            <strong>{money(mlAlert.currentNetProfit)}</strong>. Se anunciar a{" "}
            <strong className="text-emerald-800">{money(mlAlert.alternativePrice)}</strong>, você lucra{" "}
            <strong className="text-emerald-800">{money(mlAlert.alternativeNetProfit)}</strong> (
            <strong>+{money(mlAlert.profitGainIfLowered)} a mais no bolso</strong>!).
          </div>
          <button
            type="button"
            onClick={() => {
              setTestSitePrice(siteResult.suggestedPrice);
              setTestMarketplacePrice(mlAlert.alternativePrice);
              setMode("reverse");
            }}
            className="px-3.5 py-2 rounded-xl bg-amber-950 hover:bg-amber-900 text-white text-xs font-bold whitespace-nowrap flex-shrink-0 cursor-pointer"
          >
            Usar R$ 78,90
          </button>
        </div>
      )}

      {/* ALERTA AUTOMÁTICO DOS DEGRAUS DA SHOPEE 2026 (R$ 80 / R$ 100) */}
      {shopeeAlert && (
        <div className="bg-orange-50 border border-orange-300 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="text-xs text-orange-950 leading-relaxed">
            <strong>💡 Dica da Shopee 2026 (degrau de {shopeeAlert.thresholdLabel}):</strong> Vendendo a{" "}
            <strong>{money(shopeeAlert.currentPrice)}</strong>, seu lucro líquido fica em{" "}
            <strong>{money(shopeeAlert.currentNetProfit)}</strong>. Se anunciar a{" "}
            <strong className="text-emerald-800">{money(shopeeAlert.alternativePrice)}</strong>, você lucra{" "}
            <strong className="text-emerald-800">{money(shopeeAlert.alternativeNetProfit)}</strong> (
            <strong>+{money(shopeeAlert.profitGainIfLowered)} a mais no bolso</strong>!).
          </div>
          <button
            type="button"
            onClick={() => {
              setTestSitePrice(siteResult.suggestedPrice);
              setTestMarketplacePrice(shopeeAlert.alternativePrice);
              setMode("reverse");
            }}
            className="px-3.5 py-2 rounded-xl bg-orange-900 hover:bg-orange-800 text-white text-xs font-bold whitespace-nowrap flex-shrink-0 cursor-pointer"
          >
            Usar {money(shopeeAlert.alternativePrice)}
          </button>
        </div>
      )}

      {/* BLOCO 2: OS 2 CARDS VISUAIS PRINCIPAIS */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-stretch">
        {/* CARD 1: LOJA VIRTUAL (SITE) */}
        <div className="bg-white rounded-2xl border border-stone-200/90 shadow-xs p-6 flex flex-col justify-between space-y-5">
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <img
                  src={getChannelIconSrc("site")}
                  alt="Loja Virtual"
                  className="w-5 h-5 object-contain rounded-xs"
                />
                <span className="text-sm font-extrabold text-stone-900">Loja Virtual (Site)</span>
              </div>
              <span
                className={`inline-flex items-center gap-1.5 text-xs font-bold px-2.5 py-0.5 rounded-full border ${siteBadge.cls}`}
              >
                <span className={`w-1.5 h-1.5 rounded-full ${siteBadge.dot}`} />
                {pct(siteResult.netMarginPercent)} · {siteBadge.label}
              </span>
            </div>

            <div>
              <span className="text-[11px] font-semibold uppercase tracking-wider text-stone-400 block">
                {mode === "discover" ? "Preço Sugerido no Site" : "Preço Testado no Site"}
              </span>
              <div className="flex items-baseline gap-3 mt-1 flex-wrap">
                <span className="text-4xl font-extrabold text-stone-900 tracking-tight tabular-nums">
                  {money(siteResult.suggestedPrice)}
                </span>
                <span className="text-sm font-bold text-emerald-700">
                  sobram {money(siteResult.netProfit)} limpos
                </span>
                {kitQty > 1 && (
                  <span className="text-xs font-semibold text-stone-500">
                    ({money(siteResult.suggestedPrice / kitQty)}/peça)
                  </span>
                )}
              </div>

              <div className="flex items-center gap-2 flex-wrap mt-2">
                {siteMarkupFactor > 0 && (
                  <span className="inline-flex items-center gap-1 text-[11px] font-semibold bg-stone-100 text-stone-700 border border-stone-200 px-2.5 py-0.5 rounded-full tabular-nums">
                    <span>Markup {siteMarkupFactor.toFixed(2).replace(".", ",")}x</span>
                    <InfoTooltip
                      align="left"
                      text={`Multiplicador sobre o custo de ${money(effectiveTotalCost)}. Markup mede quantas vezes o preço é maior que o custo; Margem (${pct(siteResult.netMarginPercent)}) mede quanto sobra limpo da venda.`}
                    />
                  </span>
                )}
                {siteSavingsVsMkt > 1 && (
                  <span className="inline-flex items-center gap-1 text-[11px] font-semibold bg-sky-50 text-sky-800 border border-sky-200 px-2.5 py-0.5 rounded-full">
                    ✨ {money(siteSavingsVsMkt)} mais barato que nos marketplaces
                  </span>
                )}
              </div>
            </div>

            <CompositionBar
              result={siteResult}
              unitCost={unitCost}
              kitQty={kitQty}
              extraPackagingCost={extraPackagingCost}
              taxPercent={taxConfig.taxPercent}
              adsPercent={adsPercent}
            />

            {/* Comparativo Hoje vs Ideal — Loja Virtual */}
            {mode === "discover" && siteTodayPrice && siteTodayPrice > 0 && (
              isRefKitAligned && siteTodayEval ? (
                (() => {
                  const diff = Number((siteTodayPrice - siteResult.suggestedPrice).toFixed(2));
                  const isLoss = siteTodayEval.netProfit < 0;
                  const meetsGoal =
                    goalMode === "margin"
                      ? siteTodayEval.netMarginPercent >= effectiveSiteMargin - 0.5
                      : siteTodayEval.netProfit >= targetProfitBrl - 0.5;
                  return (
                    <div
                      className={`rounded-xl border px-3.5 py-2.5 text-xs space-y-1.5 ${
                        isLoss
                          ? "bg-rose-50/70 border-rose-200"
                          : meetsGoal
                          ? "bg-emerald-50/50 border-emerald-200/80"
                          : "bg-amber-50/60 border-amber-200"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <span className="text-[10px] font-bold uppercase tracking-wider text-stone-600 inline-flex items-center gap-1">
                          <span>Comparativo: Hoje no Site vs. Ideal</span>
                          <InfoTooltip
                            align="left"
                            text="Compara o preço cadastrado hoje na sua loja com o preço sugerido acima, usando as mesmas taxas e custos."
                          />
                        </span>
                        <button
                          type="button"
                          onClick={handleTestCurrentPrices}
                          className="text-[11px] font-semibold text-amber-900 hover:underline cursor-pointer"
                        >
                          Testar preço atual →
                        </button>
                      </div>
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div className="flex items-baseline gap-2 flex-wrap tabular-nums">
                          <span className="text-stone-600">
                            Hoje: <strong className="text-stone-900 text-sm">{money(siteTodayPrice)}</strong>
                          </span>
                          <span
                            className={`font-semibold ${
                              isLoss ? "text-rose-700" : "text-stone-600"
                            }`}
                          >
                            {isLoss ? "prejuízo" : "lucro"}{" "}
                            <strong>{money(siteTodayEval.netProfit)}</strong> ({pct(siteTodayEval.netMarginPercent)})
                          </span>
                        </div>
                        <span
                          className={`text-[11px] font-bold px-2 py-0.5 rounded-full border tabular-nums ${
                            isLoss
                              ? "bg-rose-100 text-rose-800 border-rose-300"
                              : meetsGoal
                              ? "bg-emerald-100 text-emerald-800 border-emerald-300"
                              : "bg-amber-100 text-amber-900 border-amber-300"
                          }`}
                        >
                          {isLoss
                            ? "🚨 Prejuízo hoje"
                            : meetsGoal
                            ? diff > 0.5
                              ? `✓ +${money(diff)} acima`
                              : "✓ Na meta"
                            : `↑ Subir +${money(Math.abs(diff))}`}
                        </span>
                      </div>
                    </div>
                  );
                })()
              ) : (
                <div className="rounded-xl border border-stone-200 bg-stone-50/80 px-3.5 py-2 text-[11px] text-stone-600 flex items-center justify-between gap-2 flex-wrap">
                  <span>
                    Anúncio atual no Site ({currentRefPrice?.refKitQty === 1 ? "1 un" : `Kit ${currentRefPrice?.refKitQty}`}):{" "}
                    <strong className="text-stone-900">{money(siteTodayPrice)}</strong>
                  </span>
                  {currentRefPrice && (
                    <button
                      type="button"
                      onClick={() => setKitQty(currentRefPrice.refKitQty)}
                      className="text-[11px] font-semibold text-amber-900 hover:underline cursor-pointer"
                    >
                      Voltar p/ {currentRefPrice.refKitQty === 1 ? "1 un" : `Kit ${currentRefPrice.refKitQty}`} e comparar
                    </button>
                  )}
                </div>
              )
            )}
          </div>

          <div className="pt-4 border-t border-stone-100 flex items-center justify-between gap-2 text-xs text-stone-500 flex-wrap">
            <span className="inline-flex items-center gap-1.5">
              <span>
                Preço mínimo (empate): <strong className="text-stone-800">{money(siteResult.breakEvenPrice)}</strong>
              </span>
              <InfoTooltip
                align="left"
                text="Menor preço possível para empatar em R$ 0,00 de lucro (cobre apenas custo, taxas e imposto). Vender abaixo disso dá prejuízo."
              />
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span>
                Cupom máx. seguro: <strong className="text-stone-800">{pct(siteResult.maxSafeDiscountPercent)}</strong>
              </span>
              <InfoTooltip
                align="right"
                text="Desconto máximo que você pode dar sobre este preço sem ficar no prejuízo."
              />
            </span>
          </div>
        </div>

        {/* CARD 2: MARKETPLACES (PREÇO ÚNICO) */}
        <div className="bg-white rounded-2xl border border-stone-200/90 shadow-xs p-6 flex flex-col justify-between space-y-5">
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-extrabold text-stone-900 inline-flex items-center gap-1.5">
                <span>Marketplaces (Preço Único)</span>
                <InfoTooltip
                  align="left"
                  text="Calculado pelo canal com maior taxa para garantir sua meta em todos. Por isso, canais com taxa menor (como Shopee e TikTok) rendem margem extra vendendo pelo mesmo preço."
                />
              </span>
              <span className="text-[11px] font-semibold text-stone-500">
                Calibrado por <strong className="text-stone-800">{unified.limitingChannelLabel}</strong>
              </span>
            </div>

            <div>
              <span className="text-[11px] font-semibold uppercase tracking-wider text-stone-400 block">
                {mode === "discover" ? "Preço Único Recomendado" : "Preço Testado nos Marketplaces"}
              </span>
              <div className="flex items-baseline gap-3 mt-1 flex-wrap">
                <span className="text-4xl font-extrabold text-amber-950 tracking-tight tabular-nums">
                  {money(unified.unifiedPrice)}
                </span>
                {kitQty > 1 && (
                  <span className="text-xs font-semibold text-stone-500">
                    ({money(unified.unifiedPrice / kitQty)}/peça)
                  </span>
                )}
                {mktMarkupFactor > 0 && (
                  <span className="inline-flex items-center gap-1 text-[11px] font-semibold bg-stone-100 text-stone-700 border border-stone-200 px-2.5 py-0.5 rounded-full tabular-nums self-center">
                    <span>Markup {mktMarkupFactor.toFixed(2).replace(".", ",")}x</span>
                    <InfoTooltip
                      align="right"
                      text={`Multiplicador sobre o custo total de ${money(effectiveTotalCost)}. Nos marketplaces o markup precisa ser maior (ex.: 2,5x a 3,2x) para cobrir ~20% de comissão + taxa fixa e manter margem líquida saudável.`}
                    />
                  </span>
                )}
              </div>
              {mode === "discover" && hasAnyMarketplaceRefPrice && !isRefKitAligned && currentRefPrice && (
                <p className="text-[11px] text-stone-500 mt-1.5 flex items-center gap-2 flex-wrap">
                  <span>
                    Comparativo atual oculto (anúncio cadastrado é{" "}
                    <strong>{currentRefPrice.refKitQty === 1 ? "1 un" : `Kit ${currentRefPrice.refKitQty}`}</strong>).
                  </span>
                  <button
                    type="button"
                    onClick={() => setKitQty(currentRefPrice.refKitQty)}
                    className="font-semibold text-amber-900 hover:underline cursor-pointer"
                  >
                    Comparar no {currentRefPrice.refKitQty === 1 ? "1 un" : `Kit ${currentRefPrice.refKitQty}`}
                  </button>
                </p>
              )}
            </div>

            {/* 3 linhas visuais com ícones oficiais + Card Hover Raio-X + Comparativo Hoje vs Ideal */}
            <div className="space-y-2.5 pt-1">
              {unified.results.map((r) => {
                const mktCh = r.channel as "shopee" | "mercadolivre" | "tiktok";
                const todayInfo = mode === "discover" ? marketplaceTodayEvals[mktCh] : undefined;
                return (
                  <MarketplaceChannelRow
                    key={r.channel}
                    result={r}
                    unitCost={unitCost}
                    kitQty={kitQty}
                    extraPackagingCost={extraPackagingCost}
                    taxPercent={taxConfig.taxPercent}
                    adsPercent={adsPercent}
                    todayInfo={todayInfo}
                    unifiedPrice={unified.unifiedPrice}
                    goalMode={goalMode}
                    targetMargin={targetMargin}
                    targetProfitBrl={targetProfitBrl}
                  />
                );
              })}
            </div>
          </div>

          {limitingMarketplaceResult && (
            <div className="pt-4 border-t border-stone-100 flex items-center justify-between gap-2 text-xs text-stone-500 flex-wrap">
              <span className="inline-flex items-center gap-1.5">
                <span>
                  Empate ({unified.limitingChannelLabel}):{" "}
                  <strong className="text-stone-800">{money(limitingMarketplaceResult.breakEvenPrice)}</strong>
                </span>
                <InfoTooltip
                  align="left"
                  text="Preço mínimo no marketplace mais exigente para não ter prejuízo (0% de lucro)."
                />
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span>
                  Cupom máx. seguro:{" "}
                  <strong className="text-stone-800">{pct(limitingMarketplaceResult.maxSafeDiscountPercent)}</strong>
                </span>
                <InfoTooltip
                  align="right"
                  text="Desconto máximo aplicável nos marketplaces sem ficar no vermelho no canal mais caro."
                />
              </span>
            </div>
          )}
        </div>
      </section>

      {/* FAIXA DE APOIO: GRUPO VIP + ATACADO + COPIAR + OPÇÕES AVANÇADAS */}
      <section className="bg-white rounded-2xl border border-stone-200/90 shadow-xs p-4 sm:p-5 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <div className="inline-flex items-center gap-2 bg-amber-50/70 border border-amber-200 rounded-xl px-3.5 py-2">
              <span className="text-amber-950 font-bold">⭐ Grupo VIP:</span>
              <strong className="text-stone-900 font-extrabold">{money(vipResult.suggestedPrice)}</strong>
              <span className="text-emerald-700 font-bold">({pct(vipResult.netMarginPercent)})</span>
              <InfoTooltip
                align="left"
                text={`Preço exclusivo com ${taxConfig.vipDiscountPercent}% de desconto sobre a Loja Virtual para clientes do Grupo VIP — faturado na Tray com as mesmas taxas do Site (${siteResult.ruleNote}).`}
              />
            </div>
            <div className="inline-flex items-center gap-2 bg-stone-50 border border-stone-200 rounded-xl px-3.5 py-2">
              <span className="text-stone-600 font-bold">📦 Atacado:</span>
              <strong className="text-stone-900 font-extrabold">{money(atacadoResult.suggestedPrice)}</strong>
              <span className="text-emerald-700 font-bold">({pct(atacadoResult.netMarginPercent)})</span>
              <InfoTooltip
                align="left"
                text={`Preço B2B com ${taxConfig.atacadoDiscountPercent}% de desconto sobre o Site para pedidos de atacado.`}
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowAdvanced((prev) => !prev)}
              className={`text-xs font-semibold px-3.5 py-2 rounded-xl border transition cursor-pointer ${
                showAdvanced || hasActiveAdvanced
                  ? "bg-amber-50 border-amber-300 text-amber-950"
                  : "bg-white border-stone-200 text-stone-700 hover:bg-stone-50"
              }`}
            >
              {showAdvanced ? "▲ Ocultar Opções Avançadas" : "⚙️ Opções Avançadas (Site, Cupom, Ads, Taxas)"}
            </button>

            <button
              type="button"
              onClick={handleCopyPrices}
              className="text-xs font-bold px-4 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white transition shadow-2xs cursor-pointer"
            >
              {copiedSummary ? "✓ Preços Copiados!" : "📋 Copiar Preços"}
            </button>
          </div>
        </div>

        {/* GAVETA RECOLHIDA DE OPÇÕES AVANÇADAS */}
        {showAdvanced && (
          <div className="pt-4 border-t border-stone-200 space-y-5">
            {/* Margem exclusiva opcional para Loja Virtual (Site) */}
            <div className="bg-sky-50/50 rounded-xl p-4 border border-sky-200/80 flex flex-col md:flex-row md:items-center justify-between gap-3">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <input
                    id="adv-custom-site-margin"
                    type="checkbox"
                    checked={useCustomSiteMargin}
                    onChange={(e) => setUseCustomSiteMargin(e.target.checked)}
                    className="w-4 h-4 rounded-sm accent-sky-700 cursor-pointer"
                  />
                  <label
                    htmlFor="adv-custom-site-margin"
                    className="text-xs font-bold text-sky-950 cursor-pointer select-none"
                  >
                    Usar margem própria na Loja Virtual (Site)
                  </label>
                  <InfoTooltip
                    align="left"
                    text="Por padrão, a Loja Virtual usa a mesma margem escolhida para os Marketplaces. Ative aqui se quiser lucrar uma % diferente só no Site (como a taxa do site é menor, dá para usar 40% e ainda manter o preço abaixo dos marketplaces)."
                  />
                </div>
                <p className="text-[11px] text-stone-500 pl-6">
                  {useCustomSiteMargin
                    ? `Ativo: o Site busca ${customSiteMargin}% de margem enquanto os Marketplaces seguem ${targetMargin}%.`
                    : `Desativado: Site e Marketplaces seguem juntos a mesma margem (${targetMargin}%).`}
                </p>
              </div>

              {useCustomSiteMargin && (
                <div className="flex items-center gap-2.5 flex-wrap pl-6 md:pl-0">
                  <div className="flex items-center gap-1">
                    {[35, 40, 50].map((v) => (
                      <button
                        key={v}
                        type="button"
                        onClick={() => setCustomSiteMargin(v)}
                        className={`text-[11px] font-bold px-2.5 py-1 rounded-lg border transition cursor-pointer ${
                          customSiteMargin === v
                            ? "bg-sky-700 text-white border-sky-700"
                            : "bg-white text-stone-600 border-stone-200 hover:bg-sky-50"
                        }`}
                      >
                        {v}%
                      </button>
                    ))}
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="range"
                      min="10"
                      max="65"
                      step="1"
                      value={customSiteMargin}
                      onChange={(e) => setCustomSiteMargin(Number(e.target.value))}
                      className="w-28 accent-sky-700 cursor-pointer"
                    />
                    <span className="text-sm font-extrabold text-sky-800 font-mono w-10 text-right tabular-nums">
                      {customSiteMargin}%
                    </span>
                  </div>
                </div>
              )}
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 text-xs">
              <div className="block">
                <div className="flex items-center gap-1">
                  <label htmlFor="adv-coupon" className="text-[10px] font-bold uppercase text-stone-500">
                    Cupom Loja (%)
                  </label>
                  <InfoTooltip
                    align="left"
                    text="Desconto promocional em cupom pago pela loja. O cálculo já compensa esse percentual no preço sugerido para proteger sua margem."
                  />
                </div>
                <select
                  id="adv-coupon"
                  value={couponPercent}
                  onChange={(e) => setCouponPercent(Number(e.target.value))}
                  className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-2.5 py-2 font-semibold text-stone-800"
                >
                  <option value={0}>Sem cupom (0%)</option>
                  <option value={5}>5% OFF</option>
                  <option value={10}>10% OFF</option>
                  <option value={15}>15% OFF</option>
                </select>
              </div>

              <div className="block">
                <div className="flex items-center gap-1">
                  <label htmlFor="adv-ads" className="text-[10px] font-bold uppercase text-stone-500">
                    Verba de Ads (%)
                  </label>
                  <InfoTooltip
                    align="center"
                    text="Percentual reservado para anúncios patrocinados (Shopee Ads, Mercado Ads ou tráfego pago) calculado sobre o preço de venda."
                  />
                </div>
                <select
                  id="adv-ads"
                  value={adsPercent}
                  onChange={(e) => setAdsPercent(Number(e.target.value))}
                  className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-2.5 py-2 font-semibold text-stone-800"
                >
                  <option value={0}>Sem Ads (0%)</option>
                  <option value={5}>5% (Moderado)</option>
                  <option value={8}>8% (Agressivo)</option>
                  <option value={12}>12% (Escala)</option>
                </select>
              </div>

              <div className="block">
                <div className="flex items-center gap-1">
                  <label htmlFor="adv-site-shipping" className="text-[10px] font-bold uppercase text-stone-500">
                    Frete Site (R$)
                  </label>
                  <InfoTooltip
                    align="center"
                    text="Valor fixo em reais de frete subsidiado por você nas vendas da Loja Virtual (ex: campanhas de frete grátis)."
                  />
                </div>
                <div className="relative mt-1 flex items-center">
                  <span className="absolute left-2.5 text-[11px] font-semibold text-stone-400 pointer-events-none select-none">
                    R$
                  </span>
                  <input
                    id="adv-site-shipping"
                    type="number"
                    step="1"
                    min="0"
                    value={taxConfig.siteSubsidizedShipping}
                    onChange={(e) =>
                      setTaxConfig({ ...taxConfig, siteSubsidizedShipping: Math.max(0, Number(e.target.value)) })
                    }
                    className="w-full rounded-lg border border-stone-300 bg-white pl-8 pr-2 py-1.5 font-mono text-stone-900"
                  />
                </div>
              </div>

              <div className="block">
                <div className="flex items-center gap-1">
                  <label htmlFor="adv-extra-pkg" className="text-[10px] font-bold uppercase text-stone-500">
                    Embalagem Extra (R$)
                  </label>
                  <InfoTooltip
                    align="center"
                    text="Custo adicional de caixa, papel de seda, fita ou mimo somado ao envio além do custo unitário da peça."
                  />
                </div>
                <div className="relative mt-1 flex items-center">
                  <span className="absolute left-2.5 text-[11px] font-semibold text-stone-400 pointer-events-none select-none">
                    R$
                  </span>
                  <input
                    id="adv-extra-pkg"
                    type="number"
                    step="0.50"
                    min="0"
                    value={extraPackagingCost}
                    onChange={(e) => setExtraPackagingCost(Math.max(0, Number(e.target.value)))}
                    className="w-full rounded-lg border border-stone-300 bg-white pl-8 pr-2 py-1.5 font-mono text-stone-900"
                  />
                </div>
              </div>

              <div className="block">
                <div className="flex items-center gap-1">
                  <label htmlFor="adv-vip-discount" className="text-[10px] font-bold uppercase text-stone-500">
                    Desconto VIP (%)
                  </label>
                  <InfoTooltip
                    align="center"
                    text="Percentual de desconto aplicado sobre o preço da Loja Virtual para definir o valor exclusivo do Grupo VIP."
                  />
                </div>
                <div className="relative mt-1 flex items-center">
                  <input
                    id="adv-vip-discount"
                    type="number"
                    step="1"
                    min="0"
                    max="50"
                    value={taxConfig.vipDiscountPercent}
                    onChange={(e) =>
                      setTaxConfig({ ...taxConfig, vipDiscountPercent: Math.max(0, Number(e.target.value)) })
                    }
                    className="w-full rounded-lg border border-stone-300 bg-white pl-2.5 pr-7 py-1.5 font-mono text-stone-900"
                  />
                  <span className="absolute right-2.5 text-[11px] font-semibold text-stone-400 pointer-events-none select-none">
                    %
                  </span>
                </div>
              </div>

              <div className="block">
                <div className="flex items-center gap-1">
                  <label htmlFor="adv-rounding" className="text-[10px] font-bold uppercase text-stone-500">
                    Arredondamento
                  </label>
                  <InfoTooltip
                    align="right"
                    text="Define o acabamento psicológico dos centavos nos preços sugeridos (ex: terminar em ,90 para maior conversão)."
                  />
                </div>
                <select
                  id="adv-rounding"
                  value={roundingMode}
                  onChange={(e) => setRoundingMode(e.target.value as RoundingMode)}
                  className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-2.5 py-2 font-semibold text-stone-800"
                >
                  <option value="90">Terminar em ,90</option>
                  <option value="10">Múltiplo de ,10</option>
                  <option value="exact">Centavos exatos</option>
                </select>
              </div>
            </div>

            <div className="bg-stone-50 rounded-xl p-4 border border-stone-200/80 space-y-3">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="text-[11px] font-bold uppercase tracking-wider text-stone-600 inline-flex items-center gap-1.5">
                  <span>Taxas das Plataformas &amp; Imposto</span>
                  <InfoTooltip
                    align="left"
                    text="Parâmetros fiscais e tarifas cobradas por cada marketplace. Já vêm preenchidos com o padrão da Mesa & Graça e podem ser ajustados se alguma taxa mudar."
                  />
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setTaxConfig({ ...DEFAULT_PRICING_TAX_CONFIG });
                    setCouponPercent(0);
                    setAdsPercent(0);
                    setExtraPackagingCost(0);
                    setUseCustomSiteMargin(false);
                    setCustomSiteMargin(40);
                    setRoundingMode("90");
                  }}
                  className="text-[11px] font-semibold text-amber-900 hover:underline cursor-pointer"
                >
                  Restaurar padrões
                </button>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-stone-200/80">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      setTaxConfig({
                        ...taxConfig,
                        useTieredMarketplaceRules: taxConfig.useTieredMarketplaceRules === false,
                      })
                    }
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition cursor-pointer ${
                      taxConfig.useTieredMarketplaceRules !== false
                        ? "bg-emerald-50 text-emerald-900 border-emerald-300"
                        : "bg-white text-stone-600 border-stone-300 hover:bg-stone-100"
                    }`}
                  >
                    {taxConfig.useTieredMarketplaceRules !== false
                      ? "✓ Tabelas Oficiais 2026 (Faixas Ativas)"
                      : "Modo Taxas Manuais (clique para ativar 2026)"}
                  </button>
                  {taxConfig.useTieredMarketplaceRules !== false && (
                    <>
                      <div className="inline-flex rounded-lg border border-stone-300 bg-white p-0.5 text-[11px]">
                        <button
                          type="button"
                          onClick={() => setTaxConfig({ ...taxConfig, mlListingType: "premium" })}
                          className={`px-2 py-0.5 rounded-md font-semibold cursor-pointer ${
                            (taxConfig.mlListingType ?? "premium") === "premium"
                              ? "bg-amber-950 text-white"
                              : "text-stone-600 hover:text-stone-900"
                          }`}
                        >
                          ML Premium (16,5% / 13,5%)
                        </button>
                        <button
                          type="button"
                          onClick={() => setTaxConfig({ ...taxConfig, mlListingType: "classic" })}
                          className={`px-2 py-0.5 rounded-md font-semibold cursor-pointer ${
                            taxConfig.mlListingType === "classic"
                              ? "bg-amber-950 text-white"
                              : "text-stone-600 hover:text-stone-900"
                          }`}
                        >
                          ML Clássico (11,5% / 10,5%)
                        </button>
                      </div>
                      <label className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-stone-300 bg-white text-[11px] font-semibold text-stone-700 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={taxConfig.tiktokSfpEnabled !== false}
                          onChange={(e) =>
                            setTaxConfig({ ...taxConfig, tiktokSfpEnabled: e.target.checked })
                          }
                          className="accent-amber-950"
                        />
                        TikTok Frete SFP (+6%)
                      </label>
                      <label className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg border border-stone-300 bg-white text-[11px] font-semibold text-stone-700">
                        <span className="text-stone-500">Plano Tray:</span>
                        <select
                          aria-label="Plano Tray"
                          value={taxConfig.trayPlan ?? "lancamento"}
                          onChange={(e) =>
                            setTaxConfig({ ...taxConfig, trayPlan: e.target.value as TrayPlanKey })
                          }
                          className="bg-transparent font-bold text-stone-900 outline-none cursor-pointer"
                        >
                          <option value="lancamento">Lançamento / Start (1,25%)</option>
                          <option value="crescimento">Crescimento (1,00%)</option>
                          <option value="avancado">Avançado (0,75%)</option>
                          <option value="enterprise">Ultra (Sob consulta)</option>
                        </select>
                      </label>
                      <label className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-stone-300 bg-white text-[11px] font-semibold text-stone-700 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={taxConfig.includeTrayHubFee !== false}
                          onChange={(e) =>
                            setTaxConfig({ ...taxConfig, includeTrayHubFee: e.target.checked })
                          }
                          className="accent-amber-950"
                        />
                        Taxa Hub Tray nos Mkts
                      </label>
                      {(() => {
                        const activeTrayPlan = resolveTrayPlanFees(taxConfig.trayPlan ?? "lancamento");
                        const currentSiteProfile =
                          taxConfig.sitePaymentProfile === "vindi_card"
                            ? "vindi_card_30d"
                            : (taxConfig.sitePaymentProfile ?? "vindi_card_30d");
                        return (
                          <label className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg border border-stone-300 bg-white text-[11px] font-semibold text-stone-700">
                            <span className="text-stone-500">Site:</span>
                            <select
                              aria-label="Perfil de pagamento no Site"
                              value={currentSiteProfile}
                              onChange={(e) =>
                                setTaxConfig({
                                  ...taxConfig,
                                  sitePaymentProfile: e.target.value as SitePaymentProfile,
                                })
                              }
                              className="bg-transparent font-bold text-stone-900 outline-none cursor-pointer"
                            >
                              <option value="vindi_card_30d">
                                Cartão 30d ({activeTrayPlan.card30dPercent.toFixed(2).replace(".", ",")}% + R$ 0,39)
                              </option>
                              <option value="vindi_card_14d">
                                Cartão 14d ({activeTrayPlan.card14dPercent.toFixed(2).replace(".", ",")}% + R$ 0,39)
                              </option>
                              <option value="vindi_pix">Pix (0,95% mín. R$ 1,60)</option>
                              <option value="vindi_boleto">Boleto (R$ 2,99 fixo)</option>
                              <option value="tray_manual">
                                PDV / Pedido Manual ({activeTrayPlan.manualOrderPercent.toFixed(2).replace(".", ",")}%)
                              </option>
                              <option value="vindi_mix">
                                Mix Manual ({taxConfig.siteGatewayPercent.toFixed(2).replace(".", ",")}% + R${" "}
                                {taxConfig.siteFixedFee.toFixed(2).replace(".", ",")})
                              </option>
                              <option value="external_gateway">
                                Outro Intermediador (+{activeTrayPlan.externalGatewayPercent.toFixed(2).replace(".", ",")}% Tray)
                              </option>
                            </select>
                          </label>
                        );
                      })()}
                    </>
                  )}
                </div>
              </div>
              {taxConfig.useTieredMarketplaceRules !== false && (() => {
                const trayPlan = resolveTrayPlanFees(taxConfig.trayPlan ?? "lancamento");
                return (
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-2 text-[11px] text-stone-600 bg-white rounded-xl p-3 border border-stone-200/80">
                    <div>
                      <strong className="text-stone-800 block mb-0.5">Tray ({trayPlan.label}):</strong>
                      <span>
                        Cartão: {trayPlan.card30dPercent.toFixed(2).replace(".", ",")}% (30d) /{" "}
                        {trayPlan.card14dPercent.toFixed(2).replace(".", ",")}% (14d) + R$ 0,39 · Pix: 0,95% (mín. R$ 1,60) · Boleto: R$ 2,99 · Hub Mkts:{" "}
                        {taxConfig.includeTrayHubFee !== false
                          ? `${trayPlan.marketplaceHubPercent.toFixed(2).replace(".", ",")}%`
                          : "desativado"}
                      </span>
                    </div>
                    <div>
                      <strong className="text-stone-800 block mb-0.5">Shopee CNPJ 2026:</strong>
                      <span>≤ R$ 79,99: 20% + R$ 4,50 · R$ 80–99: 14% + R$ 16 · R$ 100–199: 14% + R$ 20 · ≥ R$ 200: 14% + R$ 26</span>
                    </div>
                    <div>
                      <strong className="text-stone-800 block mb-0.5">Mercado Livre 2026 (300g–500g):</strong>
                      <span>
                        {(taxConfig.mlListingType ?? "premium") === "premium"
                          ? "16,5% (< R$ 150) / 13,5% (≥ R$ 150)"
                          : "11,5% (< R$ 150) / 10,5% (≥ R$ 150)"}{" "}
                        + envio escalonado R$ 6,80 a R$ 27,90
                      </span>
                    </div>
                    <div>
                      <strong className="text-stone-800 block mb-0.5">TikTok Shop 2026:</strong>
                      <span>
                        &lt; R$ 50: {taxConfig.tiktokSfpEnabled !== false ? "16%" : "10%"} + R$ 4,00 · ≥ R$ 50:{" "}
                        {taxConfig.tiktokSfpEnabled !== false ? "12%" : "6%"} + R$ 6,00
                      </span>
                    </div>
                  </div>
                );
              })()}
              <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2.5 text-xs">
                <div className="block">
                  <div className="flex items-center gap-1">
                    <label htmlFor="adv-tax-pct" className="text-[10px] font-semibold text-stone-500">
                      Imposto (%)
                    </label>
                    <InfoTooltip
                      align="left"
                      text="Alíquota de imposto sobre o faturamento (ex: Simples Nacional) descontada sobre o valor da venda em todos os canais."
                    />
                  </div>
                  <div className="relative mt-0.5 flex items-center">
                    <input
                      id="adv-tax-pct"
                      type="number"
                      step="0.5"
                      value={taxConfig.taxPercent}
                      onChange={(e) => setTaxConfig({ ...taxConfig, taxPercent: Math.max(0, Number(e.target.value)) })}
                      className="w-full rounded-lg border border-stone-300 bg-white pl-2 pr-6 py-1.5 font-mono"
                    />
                    <span className="absolute right-2 text-[10px] font-semibold text-stone-400 pointer-events-none select-none">
                      %
                    </span>
                  </div>
                </div>
                <div className="block">
                  <div className="flex items-center gap-1">
                    <label htmlFor="adv-shopee-pct" className="text-[10px] font-semibold text-stone-500">
                      Shopee (%)
                    </label>
                    <InfoTooltip
                      align="left"
                      text="Comissão percentual cobrada pela Shopee sobre o preço anunciado (inclui Programa Frete Grátis, padrão 20%)."
                    />
                  </div>
                  <div className="relative mt-0.5 flex items-center">
                    <input
                      id="adv-shopee-pct"
                      type="number"
                      step="0.5"
                      value={taxConfig.shopeeCommissionPercent}
                      onChange={(e) =>
                        setTaxConfig({ ...taxConfig, shopeeCommissionPercent: Math.max(0, Number(e.target.value)) })
                      }
                      className="w-full rounded-lg border border-stone-300 bg-white pl-2 pr-6 py-1.5 font-mono"
                    />
                    <span className="absolute right-2 text-[10px] font-semibold text-stone-400 pointer-events-none select-none">
                      %
                    </span>
                  </div>
                </div>
                <div className="block">
                  <div className="flex items-center gap-1">
                    <label htmlFor="adv-shopee-fix" className="text-[10px] font-semibold text-stone-500">
                      Shopee Fixa (R$)
                    </label>
                    <InfoTooltip
                      align="center"
                      text="Tarifa fixa em reais cobrada pela Shopee por item vendido (padrão R$ 4,50)."
                    />
                  </div>
                  <div className="relative mt-0.5 flex items-center">
                    <span className="absolute left-2 text-[10px] font-semibold text-stone-400 pointer-events-none select-none">
                      R$
                    </span>
                    <input
                      id="adv-shopee-fix"
                      type="number"
                      step="0.5"
                      value={taxConfig.shopeeFixedFee}
                      onChange={(e) =>
                        setTaxConfig({ ...taxConfig, shopeeFixedFee: Math.max(0, Number(e.target.value)) })
                      }
                      className="w-full rounded-lg border border-stone-300 bg-white pl-7 pr-2 py-1.5 font-mono"
                    />
                  </div>
                </div>
                <div className="block">
                  <div className="flex items-center gap-1">
                    <label htmlFor="adv-ml-pct" className="text-[10px] font-semibold text-stone-500">
                      ML (%)
                    </label>
                    <InfoTooltip
                      align="center"
                      text="Comissão percentual cobrada pelo Mercado Livre sobre o preço de venda (ex: 19% no anúncio Premium)."
                    />
                  </div>
                  <div className="relative mt-0.5 flex items-center">
                    <input
                      id="adv-ml-pct"
                      type="number"
                      step="0.5"
                      value={taxConfig.mlCommissionPercent}
                      onChange={(e) =>
                        setTaxConfig({ ...taxConfig, mlCommissionPercent: Math.max(0, Number(e.target.value)) })
                      }
                      className="w-full rounded-lg border border-stone-300 bg-white pl-2 pr-6 py-1.5 font-mono"
                    />
                    <span className="absolute right-2 text-[10px] font-semibold text-stone-400 pointer-events-none select-none">
                      %
                    </span>
                  </div>
                </div>
                <div className="block">
                  <div className="flex items-center gap-1">
                    <label htmlFor="adv-ml-fix" className="text-[10px] font-semibold text-stone-500">
                      ML Fixa &lt;79 (R$)
                    </label>
                    <InfoTooltip
                      align="center"
                      text="Taxa fixa em reais cobrada pelo Mercado Livre em anúncios vendidos abaixo de R$ 79,00."
                    />
                  </div>
                  <div className="relative mt-0.5 flex items-center">
                    <span className="absolute left-2 text-[10px] font-semibold text-stone-400 pointer-events-none select-none">
                      R$
                    </span>
                    <input
                      id="adv-ml-fix"
                      type="number"
                      step="0.5"
                      value={taxConfig.mlFixedFeeUnder79}
                      onChange={(e) =>
                        setTaxConfig({ ...taxConfig, mlFixedFeeUnder79: Math.max(0, Number(e.target.value)) })
                      }
                      className="w-full rounded-lg border border-stone-300 bg-white pl-7 pr-2 py-1.5 font-mono"
                    />
                  </div>
                </div>
                <div className="block">
                  <div className="flex items-center gap-1">
                    <label htmlFor="adv-ml-ship" className="text-[10px] font-semibold text-stone-500">
                      ML Frete ≥79 (R$)
                    </label>
                    <InfoTooltip
                      align="right"
                      text="Custo médio de frete grátis obrigatório descontado do vendedor no Mercado Livre quando o anúncio custa R$ 79,00 ou mais."
                    />
                  </div>
                  <div className="relative mt-0.5 flex items-center">
                    <span className="absolute left-2 text-[10px] font-semibold text-stone-400 pointer-events-none select-none">
                      R$
                    </span>
                    <input
                      id="adv-ml-ship"
                      type="number"
                      step="0.5"
                      value={taxConfig.mlFreeShippingOver79}
                      onChange={(e) =>
                        setTaxConfig({ ...taxConfig, mlFreeShippingOver79: Math.max(0, Number(e.target.value)) })
                      }
                      className="w-full rounded-lg border border-stone-300 bg-white pl-7 pr-2 py-1.5 font-mono"
                    />
                  </div>
                </div>
                <div className="block">
                  <div className="flex items-center gap-1">
                    <label htmlFor="adv-tiktok-pct" className="text-[10px] font-semibold text-stone-500">
                      TikTok (%)
                    </label>
                    <InfoTooltip
                      align="right"
                      text="Comissão percentual cobrada pelo TikTok Shop sobre o valor da venda (além da taxa fixa por pedido)."
                    />
                  </div>
                  <div className="relative mt-0.5 flex items-center">
                    <input
                      id="adv-tiktok-pct"
                      type="number"
                      step="0.5"
                      value={taxConfig.tiktokCommissionPercent}
                      onChange={(e) =>
                        setTaxConfig({ ...taxConfig, tiktokCommissionPercent: Math.max(0, Number(e.target.value)) })
                      }
                      className="w-full rounded-lg border border-stone-300 bg-white pl-2 pr-6 py-1.5 font-mono"
                    />
                    <span className="absolute right-2 text-[10px] font-semibold text-stone-400 pointer-events-none select-none">
                      %
                    </span>
                  </div>
                </div>
              </div>
            </div>

            <div className="bg-stone-50 rounded-xl p-4 border border-stone-200/80 space-y-3">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-stone-600 inline-flex items-center gap-1.5">
                    <span>🧵 Somar Custo de Confecção (Peça Nova)</span>
                    <InfoTooltip
                      align="left"
                      text="Calculadora auxiliar para descobrir o custo de produção em reais (R$) de uma peça nova somando insumos e mão de obra. Clique em 'Usar como custo' para preencher o campo principal."
                    />
                  </span>
                  <span className="text-[10px] font-medium text-stone-500 bg-white border border-stone-200 px-2 py-0.5 rounded-full">
                    Valores em R$ por peça
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setUnitCost(craftSum)}
                  className="text-xs font-bold px-3 py-1 rounded-lg bg-amber-950 hover:bg-amber-900 text-white cursor-pointer"
                >
                  Usar {money(craftSum)} como custo
                </button>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2.5 text-xs">
                {(
                  [
                    { k: "tecido", label: "Tecido (R$)" },
                    { k: "bordado", label: "Bordado (R$)" },
                    { k: "entretela", label: "Entretela (R$)" },
                    { k: "etiqueta", label: "Etiqueta (R$)" },
                    { k: "linha", label: "Linha (R$)" },
                    { k: "costura", label: "Costura (R$)" },
                    { k: "embalagem", label: "Embalagem (R$)" },
                  ] as const
                ).map((f) => (
                  <label key={f.k} className="block">
                    <span className="text-[10px] font-semibold text-stone-500">{f.label}</span>
                    <div className="relative mt-0.5 flex items-center">
                      <span className="absolute left-2 text-[10px] font-semibold text-stone-400 pointer-events-none select-none">
                        R$
                      </span>
                      <input
                        type="number"
                        step="0.10"
                        min="0"
                        value={craftParts[f.k]}
                        onChange={(e) =>
                          setCraftParts({ ...craftParts, [f.k]: Math.max(0, Number(e.target.value)) })
                        }
                        className="w-full rounded-lg border border-stone-300 bg-white pl-7 pr-2 py-1.5 font-mono"
                      />
                    </div>
                  </label>
                ))}
              </div>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
