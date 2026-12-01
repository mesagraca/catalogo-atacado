"use client";

import { useMemo, useState } from "react";
import { SHEET_COSTS_CATALOG } from "@/lib/sheet-costs";
import {
  DEFAULT_PRICING_TAX_CONFIG,
  runOmnichannelSimulation,
  type ChannelSimulationResult,
  type MarginHealthZone,
  type PricingChannelKey,
  type PricingGoalMode,
  type PricingSimulationInput,
  type PricingTaxConfig,
  type RoundingMode,
} from "@/lib/pricing-simulator";
import type { ProductProfitSummary } from "@/types/dashboard";

const money = (v?: number | null) =>
  v == null
    ? "R$ 0,00"
    : new Intl.NumberFormat("pt-BR", {
        style: "currency",
        currency: "BRL",
      }).format(v);

const pct = (v?: number | null) =>
  v == null ? "0,0%" : `${v.toFixed(1).replace(".", ",")}%`;

type SimulatorMode = "discover" | "reverse";

interface PricingCalculatorClientProps {
  /** Lista consolidada de produtos já carregados pelo dashboard para importação rápida */
  catalogProducts: ProductProfitSummary[];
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
 * Barra visual proporcional que mostra para onde vai cada real da venda (Custo / Taxas / Lucro).
 */
function CompositionBar({ result }: { result: ChannelSimulationResult }) {
  const base = Math.max(0.01, result.effectivePrice);
  const costPct = Math.max(0, Math.min(100, (result.totalCost / base) * 100));
  const feePct = Math.max(0, Math.min(100 - costPct, (result.totalDeductions / base) * 100));
  const profitPct = Math.max(0, 100 - costPct - feePct);

  return (
    <div className="space-y-1.5">
      <div className="h-2.5 w-full rounded-full bg-stone-100 overflow-hidden flex">
        <div
          style={{ width: `${costPct}%` }}
          className="bg-stone-400 transition-all duration-300"
          title={`Custo: ${money(result.totalCost)} (${pct(costPct)})`}
        />
        <div
          style={{ width: `${feePct}%` }}
          className="bg-amber-400 transition-all duration-300"
          title={`Taxas, frete e imposto: ${money(result.totalDeductions)} (${pct(feePct)})`}
        />
        <div
          style={{ width: `${profitPct}%` }}
          className={`transition-all duration-300 ${
            result.netProfit >= 0 ? "bg-emerald-500" : "bg-rose-500"
          }`}
          title={`Lucro limpo: ${money(result.netProfit)} (${pct(result.netMarginPercent)})`}
        />
      </div>
      <div className="flex items-center justify-between text-[11px] text-stone-500 flex-wrap gap-x-3 gap-y-1">
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2 h-2 rounded-full bg-stone-400" />
          Custo <strong className="text-stone-700">{money(result.totalCost)}</strong>
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2 h-2 rounded-full bg-amber-400" />
          Taxas/Imp. <strong className="text-stone-700">{money(result.totalDeductions)}</strong>
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span
            className={`w-2 h-2 rounded-full ${
              result.netProfit >= 0 ? "bg-emerald-500" : "bg-rose-500"
            }`}
          />
          Lucro{" "}
          <strong className={result.netProfit >= 0 ? "text-emerald-700" : "text-rose-700"}>
            {money(result.netProfit)}
          </strong>
        </span>
      </div>
    </div>
  );
}

/**
 * Calculadora Visual Simplificada de Precificação (Aba Precificação do Dashboard).
 *
 * @description
 * Projetada em fluxo direto e limpo para planejamento rápido de preços:
 * 1. Informe o custo (ou puxe pronto da Fábrica/Catálogo) e escolha quanto quer lucrar.
 * 2. Veja na hora o preço pronto da Loja Virtual e o Preço Único para Marketplaces
 *    com barras visuais de composição e alerta automático da faixa de R$ 79 do ML.
 * 3. Opções avançadas (cupom, Ads, frete, insumos de confecção e edição de taxas)
 *    ficam recolhidas em uma gaveta discreta para manter a tela limpa.
 *
 * @param {PricingCalculatorClientProps} props - Produtos do catálogo carregados no painel
 * @returns {JSX.Element} Interface simplificada de precificação
 * @since v3.6.0
 * @category Dashboard
 */
export function PricingCalculatorClient({ catalogProducts }: PricingCalculatorClientProps) {
  const [mode, setMode] = useState<SimulatorMode>("discover");

  // Entrada essencial
  const [itemLabel, setItemLabel] = useState<string>("Lugar Americano Natal 5 (Kit 2 un)");
  const [unitCost, setUnitCost] = useState<number>(15.2);
  const [kitQty, setKitQty] = useState<number>(2);
  const [extraPackagingCost, setExtraPackagingCost] = useState<number>(0);

  // Meta principal (simples e unificada)
  const [goalMode, setGoalMode] = useState<PricingGoalMode>("margin");
  const [targetMargin, setTargetMargin] = useState<number>(30);
  const [targetProfitBrl, setTargetProfitBrl] = useState<number>(25);
  const [roundingMode, setRoundingMode] = useState<RoundingMode>("90");

  // Preços manuais no modo "Testar um Preço"
  const [testSitePrice, setTestSitePrice] = useState<number>(59.9);
  const [testMarketplacePrice, setTestMarketplacePrice] = useState<number>(78.9);

  // Gaveta recolhida: Opções Avançadas
  const [showAdvanced, setShowAdvanced] = useState<boolean>(false);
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

  // Referência de preço atual quando selecionado do catálogo
  const [currentRefPrice, setCurrentRefPrice] = useState<{
    site?: number;
    avg?: number;
    channel?: string;
  } | null>(null);
  const [copiedSummary, setCopiedSummary] = useState<boolean>(false);

  // Lista pronta para o dropdown único (Coleções da Fábrica + Produtos do Catálogo)
  const collectionKeys = useMemo(() => Object.keys(SHEET_COSTS_CATALOG).sort(), []);
  const uniqueCatalogItems = useMemo(() => {
    const map = new Map<string, ProductProfitSummary>();
    for (const p of catalogProducts) {
      const key = (p.sku || String(p.product_id)).toUpperCase();
      const existing = map.get(key);
      if (!existing || p.units_sold > existing.units_sold) {
        map.set(key, p);
      }
    }
    return Array.from(map.values())
      .filter((p) => p.units_sold > 0 && p.total_cost > 0)
      .sort((a, b) => b.units_sold - a.units_sold)
      .slice(0, 60);
  }, [catalogProducts]);

  const totalCost = Number((Math.max(0, unitCost) * Math.max(1, kitQty)).toFixed(2));
  // No Site, meta naturalmente 10 p.p. acima dos marketplaces (ou no mínimo 35%) quando usando slider único
  const targetSiteMarginPercent = Math.min(65, Math.max(targetMargin + 10, 35));

  const simulationInput: PricingSimulationInput = useMemo(
    () => ({
      productCost: totalCost,
      extraPackagingCost: Math.max(0, extraPackagingCost),
      targetSiteMarginPercent,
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
      targetSiteMarginPercent,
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
      promo: Number((testSitePrice * 0.9).toFixed(2)),
      atacado: Number((testSitePrice * (1 - taxConfig.atacadoDiscountPercent / 100)).toFixed(2)),
      shopee: testMarketplacePrice,
      mercadolivre: testMarketplacePrice,
      tiktok: testMarketplacePrice,
    };
  }, [mode, testSitePrice, testMarketplacePrice, taxConfig.atacadoDiscountPercent]);

  const simulation = useMemo(
    () => runOmnichannelSimulation(simulationInput, customPrices),
    [simulationInput, customPrices],
  );

  const siteResult = simulation.channels.find((c) => c.channel === "site")!;
  const promoResult = simulation.channels.find((c) => c.channel === "promo")!;
  const atacadoResult = simulation.channels.find((c) => c.channel === "atacado")!;
  const unified = simulation.unifiedMarketplace;
  const mlAlert = mode === "reverse" ? simulation.mlTrapAlert : unified.mlTrapAlert || simulation.mlTrapAlert;

  const siteBadge = getHealthBadge(siteResult.health);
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

  const handleQuickSelect = (value: string) => {
    if (!value) return;
    if (value.startsWith("factory:")) {
      const [, colKey, piece] = value.split(":");
      const col = SHEET_COSTS_CATALOG[colKey];
      if (!col) return;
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
      return;
    }

    if (value.startsWith("catalog:")) {
      const sku = value.slice("catalog:".length);
      const found = uniqueCatalogItems.find((p) => (p.sku || String(p.product_id)) === sku);
      if (!found) return;
      const inferredUnit = Number((found.total_cost / found.units_sold).toFixed(2));
      setItemLabel(found.name.replace(/<br\s*\/?>/gi, " - "));
      setUnitCost(inferredUnit);
      setKitQty(1);
      setCurrentRefPrice({
        site: found.base_price,
        avg: found.unit_avg_price,
        channel: found.main_channel,
      });
      if (found.base_price && found.base_price > 0) setTestSitePrice(Number(found.base_price.toFixed(2)));
      if (found.channel_listing_price && found.channel_listing_price > 0) {
        setTestMarketplacePrice(Number(found.channel_listing_price.toFixed(2)));
      }
    }
  };

  const handleCopyPrices = () => {
    const summary = [
      `🏷️ *Preços Planejados — ${itemLabel}*`,
      `Custo: ${money(totalCost + extraPackagingCost)} (${kitQty} un)`,
      ``,
      `🛒 *Loja Virtual:* ${money(siteResult.suggestedPrice)} (Lucro ${money(siteResult.netProfit)} · ${pct(siteResult.netMarginPercent)})`,
      `🛍️ *Marketplaces (Preço Único):* ${money(unified.unifiedPrice)}`,
      ...unified.results.map((r) => `  • ${r.label}: sobra ${money(r.netProfit)} (${pct(r.netMarginPercent)})`),
      ``,
      `💬 *Grupo Promo:* ${money(promoResult.suggestedPrice)} | 📦 *Atacado:* ${money(atacadoResult.suggestedPrice)}`,
    ].join("\n");

    if (typeof navigator !== "undefined" && navigator.clipboard) {
      navigator.clipboard.writeText(summary).then(() => {
        setCopiedSummary(true);
        setTimeout(() => setCopiedSummary(false), 2500);
      });
    }
  };

  const hasActiveAdvanced =
    couponPercent > 0 ||
    adsPercent > 0 ||
    extraPackagingCost > 0 ||
    taxConfig.siteSubsidizedShipping > 0;

  return (
    <div className="max-w-5xl mx-auto space-y-5">
      {/* BLOCO 1: ENTRADA SIMPLIFICADA */}
      <section className="bg-white rounded-2xl border border-stone-200/90 shadow-xs p-5 sm:p-6 space-y-5">
        {/* Topo enxuto */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-stone-100">
          <div>
            <h2 className="text-lg font-extrabold text-stone-900 tracking-tight">
              Calculadora de Preços
            </h2>
            <p className="text-xs text-stone-500 mt-0.5">
              Informe o custo do produto e escolha a margem — o painel calcula o preço seguro para cada canal.
            </p>
          </div>

          <div className="inline-flex items-center bg-stone-100 p-1 rounded-xl border border-stone-200 text-xs font-semibold self-start sm:self-auto">
            <button
              type="button"
              onClick={() => setMode("discover")}
              className={`px-3 py-1.5 rounded-lg transition cursor-pointer ${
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
              className={`px-3 py-1.5 rounded-lg transition cursor-pointer ${
                mode === "reverse"
                  ? "bg-amber-950 text-white shadow-2xs font-bold"
                  : "text-stone-600 hover:text-stone-900"
              }`}
            >
              Testar um Preço
            </button>
          </div>
        </div>

        {/* Linha 1: Seletor opcional de produto pronto + Custo + Kit */}
        <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-end">
          {/* Puxar produto pronto */}
          <label className="md:col-span-5 block">
            <span className="text-[11px] font-bold uppercase tracking-wider text-stone-500 block mb-1.5">
              Produto (opcional — puxa custo pronto)
            </span>
            <select
              defaultValue=""
              onChange={(e) => handleQuickSelect(e.target.value)}
              className="w-full text-xs font-semibold bg-stone-50 hover:bg-white border border-stone-300 rounded-xl px-3 py-2.5 text-stone-800 focus:outline-none focus:ring-1 focus:ring-amber-950 cursor-pointer"
            >
              <option value="">{itemLabel} (escolher outro...)</option>
              <optgroup label="🧵 Coleções da Fábrica (Planilha Oficial)">
                {collectionKeys.map((key) => (
                  <option key={`${key}-la`} value={`factory:${key}:la`}>
                    {SHEET_COSTS_CATALOG[key].title} — Lugar Americano ({money(SHEET_COSTS_CATALOG[key].lugar_americano.unit)}/un)
                  </option>
                ))}
                {collectionKeys.map((key) => (
                  <option key={`${key}-gn`} value={`factory:${key}:gn`}>
                    {SHEET_COSTS_CATALOG[key].title} — Guardanapo ({money(SHEET_COSTS_CATALOG[key].guardanapo.unit)}/un)
                  </option>
                ))}
                {collectionKeys.map((key) => (
                  <option key={`${key}-kit6`} value={`factory:${key}:kit6`}>
                    {SHEET_COSTS_CATALOG[key].title} — Kit 6 Peças ({money(SHEET_COSTS_CATALOG[key].kit_completo_6pecas)})
                  </option>
                ))}
              </optgroup>
              {uniqueCatalogItems.length > 0 && (
                <optgroup label="📦 Produtos do Catálogo">
                  {uniqueCatalogItems.map((p) => {
                    const sku = p.sku || String(p.product_id);
                    const c = p.total_cost / p.units_sold;
                    return (
                      <option key={sku} value={`catalog:${sku}`}>
                        {p.name.replace(/<br\s*\/?>/gi, " - ").slice(0, 48)} ({money(c)})
                      </option>
                    );
                  })}
                </optgroup>
              )}
            </select>
          </label>

          {/* Custo Unitário */}
          <label className="md:col-span-3 block">
            <span className="text-[11px] font-bold uppercase tracking-wider text-stone-500 block mb-1.5">
              Custo da Peça (R$)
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
              className="w-full text-base font-extrabold font-mono bg-amber-50/60 border border-amber-300 rounded-xl px-3.5 py-2 text-stone-900 focus:bg-white focus:outline-none focus:ring-2 focus:ring-amber-950/20"
            />
          </label>

          {/* Montar Kit */}
          <div className="md:col-span-4">
            <div className="flex items-center justify-between mb-1.5">
              <span className="text-[11px] font-bold uppercase tracking-wider text-stone-500">
                Quantidade no Anúncio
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
                  className={`py-2 rounded-xl text-xs font-bold border transition cursor-pointer ${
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

        {/* Linha 2: Quanto quer lucrar OU Preços para testar */}
        <div className="pt-4 border-t border-stone-100">
          {mode === "discover" ? (
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div className="flex-1 space-y-2">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className="text-xs font-bold text-stone-800">
                    {goalMode === "margin"
                      ? "Quanto de margem limpa você quer garantir nos Marketplaces?"
                      : "Quanto de lucro limpo (R$) você quer colocar no bolso?"}
                  </span>
                  <button
                    type="button"
                    onClick={() => setGoalMode(goalMode === "margin" ? "profit" : "margin")}
                    className="text-[11px] font-semibold text-amber-900 hover:underline cursor-pointer"
                  >
                    {goalMode === "margin" ? "Prefiro definir em R$" : "Prefiro definir em %"}
                  </button>
                </div>

                {goalMode === "margin" ? (
                  <div className="flex items-center gap-3">
                    <input
                      type="range"
                      min="15"
                      max="45"
                      step="1"
                      value={targetMargin}
                      onChange={(e) => setTargetMargin(Number(e.target.value))}
                      className="flex-1 accent-emerald-700 cursor-pointer"
                    />
                    <span className="text-lg font-extrabold text-emerald-700 font-mono w-14 text-right">
                      {targetMargin}%
                    </span>
                  </div>
                ) : (
                  <div className="flex items-center gap-2 max-w-xs">
                    <span className="text-sm font-bold text-stone-500">R$</span>
                    <input
                      type="number"
                      step="1"
                      min="1"
                      value={targetProfitBrl}
                      onChange={(e) => setTargetProfitBrl(Math.max(0, Number(e.target.value)))}
                      className="w-32 text-base font-extrabold font-mono bg-emerald-50/60 border border-emerald-300 rounded-xl px-3 py-1.5 text-emerald-950 focus:bg-white focus:outline-none"
                    />
                    <span className="text-xs text-stone-500">livres por venda</span>
                  </div>
                )}
              </div>

              {goalMode === "margin" && (
                <div className="flex items-center gap-1.5 flex-shrink-0">
                  {[
                    { val: 25, label: "25% Competitivo" },
                    { val: 30, label: "30% Ideal" },
                    { val: 35, label: "35% Alto" },
                  ].map((preset) => (
                    <button
                      key={preset.val}
                      type="button"
                      onClick={() => setTargetMargin(preset.val)}
                      className={`text-xs font-bold px-3 py-2 rounded-xl border transition cursor-pointer ${
                        targetMargin === preset.val
                          ? "bg-emerald-700 text-white border-emerald-700 shadow-2xs"
                          : "bg-stone-50 text-stone-700 border-stone-200 hover:bg-stone-100"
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
                <span className="text-xs font-bold text-stone-700 block mb-1">
                  Preço que quero testar no Site (R$)
                </span>
                <input
                  type="number"
                  step="0.10"
                  min="0"
                  value={testSitePrice}
                  onChange={(e) => setTestSitePrice(Math.max(0, Number(e.target.value)))}
                  className="w-full text-lg font-extrabold font-mono bg-sky-50/50 border border-sky-300 rounded-xl px-4 py-2.5 text-sky-950 focus:bg-white focus:outline-none"
                />
              </label>
              <label className="block">
                <span className="text-xs font-bold text-stone-700 block mb-1">
                  Preço que quero testar nos Marketplaces (R$)
                </span>
                <input
                  type="number"
                  step="0.10"
                  min="0"
                  value={testMarketplacePrice}
                  onChange={(e) => setTestMarketplacePrice(Math.max(0, Number(e.target.value)))}
                  className="w-full text-lg font-extrabold font-mono bg-amber-50/50 border border-amber-300 rounded-xl px-4 py-2.5 text-amber-950 focus:bg-white focus:outline-none"
                />
              </label>
            </div>
          )}
        </div>
      </section>

      {/* ALERTA AUTOMÁTICO DA ARMADILHA DOS R$ 79 NO MERCADO LIVRE (SÓ APARECE QUANDO RELEVANTE) */}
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

      {/* BLOCO 2: OS 2 CARDS VISUAIS PRINCIPAIS */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-5">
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
              </div>
              {currentRefPrice?.site && (
                <p className="text-[11px] text-sky-700 font-medium mt-1">
                  Preço atual no catálogo: <strong>{money(currentRefPrice.site)}</strong>
                </p>
              )}
            </div>

            <CompositionBar result={siteResult} />
          </div>

          <div className="pt-4 border-t border-stone-100 flex items-center justify-between text-xs text-stone-500">
            <span>
              Preço mínimo (empate): <strong className="text-stone-800">{money(siteResult.breakEvenPrice)}</strong>
            </span>
            <span>
              Cupom máx. seguro: <strong className="text-stone-800">{pct(siteResult.maxSafeDiscountPercent)}</strong>
            </span>
          </div>
        </div>

        {/* CARD 2: MARKETPLACES (PREÇO ÚNICO) */}
        <div className="bg-white rounded-2xl border border-stone-200/90 shadow-xs p-6 flex flex-col justify-between space-y-5">
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-extrabold text-stone-900">
                Marketplaces (Preço Único)
              </span>
              <span className="text-[11px] font-semibold text-stone-500">
                Protege todos os canais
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
                <span className="text-xs text-stone-500">
                  calibrado por <strong>{unified.limitingChannelLabel}</strong>
                </span>
              </div>
              {currentRefPrice?.avg && (
                <p className="text-[11px] text-amber-800 font-medium mt-1">
                  Média praticada ({currentRefPrice.channel}): <strong>{money(currentRefPrice.avg)}</strong>
                </p>
              )}
            </div>

            {/* 3 linhas visuais com ícones oficiais */}
            <div className="space-y-2.5 pt-1">
              {unified.results.map((r) => {
                const badge = getHealthBadge(r.health);
                const barWidth = Math.max(4, Math.min(100, Math.max(0, r.netMarginPercent) * 1.8));
                return (
                  <div
                    key={r.channel}
                    className="rounded-xl border border-stone-100 bg-stone-50/70 px-3.5 py-2.5 space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <img
                          src={getChannelIconSrc(r.channel)}
                          alt={r.label}
                          className="w-4 h-4 object-contain rounded-xs flex-shrink-0"
                        />
                        <span className="text-xs font-bold text-stone-900 truncate">{r.label}</span>
                        <span className="text-[10px] text-stone-400 hidden sm:inline truncate">
                          ({r.ruleNote})
                        </span>
                      </div>
                      <div className="flex items-center gap-2 flex-shrink-0">
                        <strong
                          className={`text-xs font-extrabold tabular-nums ${
                            r.netProfit >= 0 ? "text-emerald-700" : "text-rose-700"
                          }`}
                        >
                          {money(r.netProfit)}
                        </strong>
                        <span
                          className={`text-[11px] font-bold px-2 py-0.5 rounded-full border tabular-nums ${badge.cls}`}
                        >
                          {pct(r.netMarginPercent)}
                        </span>
                      </div>
                    </div>
                    <div className="h-1.5 w-full rounded-full bg-stone-200/80 overflow-hidden">
                      <div
                        style={{ width: `${barWidth}%` }}
                        className={`h-full rounded-full transition-all duration-300 ${badge.dot}`}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </section>

      {/* FAIXA DE APOIO: GRUPO PROMO + ATACADO + COPIAR + OPÇÕES AVANÇADAS */}
      <section className="bg-white rounded-2xl border border-stone-200/90 shadow-xs p-4 sm:p-5 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-4 text-xs">
            <div className="inline-flex items-center gap-2 bg-stone-50 border border-stone-200 rounded-xl px-3 py-2">
              <span className="text-stone-500 font-semibold">Grupo Promo:</span>
              <strong className="text-stone-900 font-extrabold">{money(promoResult.suggestedPrice)}</strong>
              <span className="text-emerald-700 font-bold">({pct(promoResult.netMarginPercent)})</span>
            </div>
            <div className="inline-flex items-center gap-2 bg-stone-50 border border-stone-200 rounded-xl px-3 py-2">
              <span className="text-stone-500 font-semibold">Atacado:</span>
              <strong className="text-stone-900 font-extrabold">{money(atacadoResult.suggestedPrice)}</strong>
              <span className="text-emerald-700 font-bold">({pct(atacadoResult.netMarginPercent)})</span>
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
              {showAdvanced ? "▲ Ocultar Opções Avançadas" : "⚙️ Opções Avançadas (Cupom, Ads, Taxas)"}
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
            {/* Simulações de Cupom, Ads, Frete Site, Embalagem Extra e Arredondamento */}
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 text-xs">
              <label className="block">
                <span className="text-[10px] font-bold uppercase text-stone-500">Cupom Loja (%)</span>
                <select
                  value={couponPercent}
                  onChange={(e) => setCouponPercent(Number(e.target.value))}
                  className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-2.5 py-2 font-semibold text-stone-800"
                >
                  <option value={0}>Sem cupom (0%)</option>
                  <option value={5}>5% OFF</option>
                  <option value={10}>10% OFF</option>
                  <option value={15}>15% OFF</option>
                </select>
              </label>

              <label className="block">
                <span className="text-[10px] font-bold uppercase text-stone-500">Verba de Ads (%)</span>
                <select
                  value={adsPercent}
                  onChange={(e) => setAdsPercent(Number(e.target.value))}
                  className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-2.5 py-2 font-semibold text-stone-800"
                >
                  <option value={0}>Sem Ads (0%)</option>
                  <option value={5}>5% (Moderado)</option>
                  <option value={8}>8% (Agressivo)</option>
                  <option value={12}>12% (Escala)</option>
                </select>
              </label>

              <label className="block">
                <span className="text-[10px] font-bold uppercase text-stone-500">Frete Site (R$)</span>
                <input
                  type="number"
                  step="1"
                  min="0"
                  value={taxConfig.siteSubsidizedShipping}
                  onChange={(e) =>
                    setTaxConfig({ ...taxConfig, siteSubsidizedShipping: Math.max(0, Number(e.target.value)) })
                  }
                  className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 font-mono text-stone-900"
                />
              </label>

              <label className="block">
                <span className="text-[10px] font-bold uppercase text-stone-500">Embalagem Extra (R$)</span>
                <input
                  type="number"
                  step="0.50"
                  min="0"
                  value={extraPackagingCost}
                  onChange={(e) => setExtraPackagingCost(Math.max(0, Number(e.target.value)))}
                  className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 font-mono text-stone-900"
                />
              </label>

              <label className="block">
                <span className="text-[10px] font-bold uppercase text-stone-500">Arredondamento</span>
                <select
                  value={roundingMode}
                  onChange={(e) => setRoundingMode(e.target.value as RoundingMode)}
                  className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-2.5 py-2 font-semibold text-stone-800"
                >
                  <option value="90">Terminar em ,90</option>
                  <option value="10">Múltiplo de ,10</option>
                  <option value="exact">Centavos exatos</option>
                </select>
              </label>
            </div>

            {/* Taxas e Impostos */}
            <div className="bg-stone-50 rounded-xl p-4 border border-stone-200/80 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold uppercase tracking-wider text-stone-600">
                  Taxas das Plataformas &amp; Imposto
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setTaxConfig({ ...DEFAULT_PRICING_TAX_CONFIG });
                    setCouponPercent(0);
                    setAdsPercent(0);
                    setExtraPackagingCost(0);
                  }}
                  className="text-[11px] font-semibold text-amber-900 hover:underline cursor-pointer"
                >
                  Restaurar padrões
                </button>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2.5 text-xs">
                <label className="block">
                  <span className="text-[10px] font-semibold text-stone-500">Imposto (%)</span>
                  <input
                    type="number"
                    step="0.5"
                    value={taxConfig.taxPercent}
                    onChange={(e) => setTaxConfig({ ...taxConfig, taxPercent: Math.max(0, Number(e.target.value)) })}
                    className="mt-0.5 w-full rounded-lg border border-stone-300 bg-white px-2 py-1.5 font-mono"
                  />
                </label>
                <label className="block">
                  <span className="text-[10px] font-semibold text-stone-500">Shopee (%)</span>
                  <input
                    type="number"
                    step="0.5"
                    value={taxConfig.shopeeCommissionPercent}
                    onChange={(e) =>
                      setTaxConfig({ ...taxConfig, shopeeCommissionPercent: Math.max(0, Number(e.target.value)) })
                    }
                    className="mt-0.5 w-full rounded-lg border border-stone-300 bg-white px-2 py-1.5 font-mono"
                  />
                </label>
                <label className="block">
                  <span className="text-[10px] font-semibold text-stone-500">Shopee Fixa</span>
                  <input
                    type="number"
                    step="0.5"
                    value={taxConfig.shopeeFixedFee}
                    onChange={(e) =>
                      setTaxConfig({ ...taxConfig, shopeeFixedFee: Math.max(0, Number(e.target.value)) })
                    }
                    className="mt-0.5 w-full rounded-lg border border-stone-300 bg-white px-2 py-1.5 font-mono"
                  />
                </label>
                <label className="block">
                  <span className="text-[10px] font-semibold text-stone-500">ML (%)</span>
                  <input
                    type="number"
                    step="0.5"
                    value={taxConfig.mlCommissionPercent}
                    onChange={(e) =>
                      setTaxConfig({ ...taxConfig, mlCommissionPercent: Math.max(0, Number(e.target.value)) })
                    }
                    className="mt-0.5 w-full rounded-lg border border-stone-300 bg-white px-2 py-1.5 font-mono"
                  />
                </label>
                <label className="block">
                  <span className="text-[10px] font-semibold text-stone-500">ML Fixa &lt;79</span>
                  <input
                    type="number"
                    step="0.5"
                    value={taxConfig.mlFixedFeeUnder79}
                    onChange={(e) =>
                      setTaxConfig({ ...taxConfig, mlFixedFeeUnder79: Math.max(0, Number(e.target.value)) })
                    }
                    className="mt-0.5 w-full rounded-lg border border-stone-300 bg-white px-2 py-1.5 font-mono"
                  />
                </label>
                <label className="block">
                  <span className="text-[10px] font-semibold text-stone-500">ML Frete ≥79</span>
                  <input
                    type="number"
                    step="0.5"
                    value={taxConfig.mlFreeShippingOver79}
                    onChange={(e) =>
                      setTaxConfig({ ...taxConfig, mlFreeShippingOver79: Math.max(0, Number(e.target.value)) })
                    }
                    className="mt-0.5 w-full rounded-lg border border-stone-300 bg-white px-2 py-1.5 font-mono"
                  />
                </label>
                <label className="block">
                  <span className="text-[10px] font-semibold text-stone-500">TikTok (%)</span>
                  <input
                    type="number"
                    step="0.5"
                    value={taxConfig.tiktokCommissionPercent}
                    onChange={(e) =>
                      setTaxConfig({ ...taxConfig, tiktokCommissionPercent: Math.max(0, Number(e.target.value)) })
                    }
                    className="mt-0.5 w-full rounded-lg border border-stone-300 bg-white px-2 py-1.5 font-mono"
                  />
                </label>
              </div>
            </div>

            {/* Somador rápido de custo de confecção */}
            <div className="bg-stone-50 rounded-xl p-4 border border-stone-200/80 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-bold uppercase tracking-wider text-stone-600">
                  🧵 Somar Custo de Confecção (Peça Nova)
                </span>
                <button
                  type="button"
                  onClick={() => setUnitCost(craftSum)}
                  className="text-xs font-bold px-3 py-1 rounded-lg bg-amber-950 hover:bg-amber-900 text-white cursor-pointer"
                >
                  Usar {money(craftSum)} como custo
                </button>
              </div>
              <div className="grid grid-cols-3 sm:grid-cols-7 gap-2 text-xs">
                {(
                  [
                    { k: "tecido", label: "Tecido" },
                    { k: "bordado", label: "Bordado" },
                    { k: "entretela", label: "Entretela" },
                    { k: "etiqueta", label: "Etiqueta" },
                    { k: "linha", label: "Linha" },
                    { k: "costura", label: "Costura" },
                    { k: "embalagem", label: "Embalagem" },
                  ] as const
                ).map((f) => (
                  <label key={f.k} className="block">
                    <span className="text-[10px] font-semibold text-stone-500">{f.label}</span>
                    <input
                      type="number"
                      step="0.10"
                      min="0"
                      value={craftParts[f.k]}
                      onChange={(e) =>
                        setCraftParts({ ...craftParts, [f.k]: Math.max(0, Number(e.target.value)) })
                      }
                      className="mt-0.5 w-full rounded-lg border border-stone-300 bg-white px-2 py-1.5 font-mono"
                    />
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
