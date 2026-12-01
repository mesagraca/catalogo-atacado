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
type ProductSourceMode = "custom" | "catalog" | "factory";

interface PricingCalculatorClientProps {
  /** Lista consolidada de produtos já carregados pelo dashboard para importação rápida */
  catalogProducts: ProductProfitSummary[];
}

function getHealthBadgeClasses(health: MarginHealthZone): string {
  if (health === "healthy") {
    return "bg-emerald-50 text-emerald-800 border-emerald-200";
  }
  if (health === "warning") {
    return "bg-amber-50 text-amber-900 border-amber-200";
  }
  return "bg-rose-50 text-rose-800 border-rose-200";
}

function getHealthLabel(health: MarginHealthZone): string {
  if (health === "healthy") return "Saudável";
  if (health === "warning") return "Atenção";
  return "Crítica";
}

function getChannelDotClass(channel: PricingChannelKey): string {
  if (channel === "site") return "bg-sky-600";
  if (channel === "promo") return "bg-emerald-600";
  if (channel === "atacado") return "bg-stone-600";
  if (channel === "shopee") return "bg-orange-500";
  if (channel === "mercadolivre") return "bg-amber-400";
  return "bg-zinc-900";
}

/**
 * Planejador Inteligente de Preços (Aba Precificação do Dashboard).
 *
 * @description
 * Interface simples e visual criada para as dirigentes da Mesa & Graça definirem
 * preços saudáveis em todos os canais (Site, Grupo Promo, Atacado, Shopee, Mercado Livre
 * e TikTok Shop) com proteção automática contra taxas fixas, frete grátis do ML (>= R$ 79),
 * cupons e verba de anúncios.
 *
 * @param {PricingCalculatorClientProps} props - Catálogo de produtos do dashboard
 * @returns {JSX.Element} Interface completa do simulador de precificação
 * @since v3.5.0
 * @category Dashboard
 */
export function PricingCalculatorClient({ catalogProducts }: PricingCalculatorClientProps) {
  // Modo principal: descobrir preço ideal vs testar preço em mente
  const [mode, setMode] = useState<SimulatorMode>("discover");
  const [sourceMode, setSourceMode] = useState<ProductSourceMode>("factory");

  // Identificação do item / custo
  const [itemLabel, setItemLabel] = useState<string>("Lugar Americano Natal 5 (Kit 2 un)");
  const [unitCost, setUnitCost] = useState<number>(15.2);
  const [kitMultiplier, setKitMultiplier] = useState<number>(2);
  const [extraPackagingCost, setExtraPackagingCost] = useState<number>(0);

  // Busca de catálogo
  const [catalogSearch, setCatalogSearch] = useState<string>("");
  const [selectedCatalogCurrentPrices, setSelectedCatalogCurrentPrices] = useState<{
    site?: number;
    channelAvg?: number;
    channelName?: string;
  } | null>(null);

  // Coleções da fábrica (27 temas da planilha oficial)
  const collectionKeys = useMemo(() => Object.keys(SHEET_COSTS_CATALOG).sort(), []);
  const [selectedCollection, setSelectedCollection] = useState<string>("NATAL 5");

  // Calculadora detalhada de confecção (sanfona opcional)
  const [showCraftCostBuilder, setShowCraftCostBuilder] = useState<boolean>(false);
  const [craftParts, setCraftParts] = useState({
    tecido: 8.3,
    bordado: 0.4,
    entretela: 1.0,
    etiqueta: 1.0,
    linha: 1.0,
    costura: 2.0,
    embalagem: 1.5,
  });

  // Metas no modo "Descobrir Preço Ideal"
  const [goalMode, setGoalMode] = useState<PricingGoalMode>("margin");
  const [targetSiteMarginPercent, setTargetSiteMarginPercent] = useState<number>(40);
  const [targetMarketplaceMarginPercent, setTargetMarketplaceMarginPercent] = useState<number>(30);
  const [targetProfitBrl, setTargetProfitBrl] = useState<number>(25);
  const [roundingMode, setRoundingMode] = useState<RoundingMode>("90");

  // Preços manuais no modo "Testar um Preço" (Raio-X Reverso)
  const [testSitePrice, setTestSitePrice] = useState<number>(59.9);
  const [testMarketplacePrice, setTestMarketplacePrice] = useState<number>(78.9);

  // Simulador "E se?" (Cupom, Ads, Frete subsidiado)
  const [couponPercent, setCouponPercent] = useState<number>(0);
  const [adsPercent, setAdsPercent] = useState<number>(0);

  // Parâmetros avançados de taxas & impostos (recolhido por padrão)
  const [showTaxSettings, setShowTaxSettings] = useState<boolean>(false);
  const [taxConfig, setTaxConfig] = useState<PricingTaxConfig>({ ...DEFAULT_PRICING_TAX_CONFIG });

  // Canal selecionado para exibir na Esteira Visual detalhada
  const [selectedChannelDetail, setSelectedChannelDetail] = useState<PricingChannelKey>("mercadolivre");
  const [copiedSummary, setCopiedSummary] = useState<boolean>(false);

  // Deduplica produtos do catálogo por SKU para o seletor rápido
  const uniqueCatalogItems = useMemo(() => {
    const map = new Map<string, ProductProfitSummary>();
    for (const p of catalogProducts) {
      const key = (p.sku || String(p.product_id)).toUpperCase();
      const existing = map.get(key);
      if (!existing || p.units_sold > existing.units_sold) {
        map.set(key, p);
      }
    }
    return Array.from(map.values()).sort((a, b) => b.units_sold - a.units_sold);
  }, [catalogProducts]);

  const filteredCatalogItems = useMemo(() => {
    const q = catalogSearch.trim().toLowerCase();
    if (!q) return uniqueCatalogItems.slice(0, 8);
    return uniqueCatalogItems
      .filter(
        (p) =>
          p.name.toLowerCase().includes(q) ||
          (p.sku || "").toLowerCase().includes(q),
      )
      .slice(0, 10);
  }, [uniqueCatalogItems, catalogSearch]);

  const totalProductCost = Number((Math.max(0, unitCost) * Math.max(1, kitMultiplier)).toFixed(2));

  const simulationInput: PricingSimulationInput = useMemo(
    () => ({
      productCost: totalProductCost,
      extraPackagingCost: Math.max(0, extraPackagingCost),
      targetSiteMarginPercent,
      targetMarketplaceMarginPercent,
      targetProfitBrl,
      goalMode,
      couponPercent,
      adsPercent,
      roundingMode,
      config: taxConfig,
    }),
    [
      totalProductCost,
      extraPackagingCost,
      targetSiteMarginPercent,
      targetMarketplaceMarginPercent,
      targetProfitBrl,
      goalMode,
      couponPercent,
      adsPercent,
      roundingMode,
      taxConfig,
    ],
  );

  const customPricesOverride = useMemo(() => {
    if (mode !== "reverse") return undefined;
    const atacadoCalc = Number(
      (testSitePrice * (1 - taxConfig.atacadoDiscountPercent / 100)).toFixed(2),
    );
    return {
      site: testSitePrice,
      promo: Number((testSitePrice * 0.9).toFixed(2)),
      atacado: atacadoCalc,
      shopee: testMarketplacePrice,
      mercadolivre: testMarketplacePrice,
      tiktok: testMarketplacePrice,
    };
  }, [mode, testSitePrice, testMarketplacePrice, taxConfig.atacadoDiscountPercent]);

  const simulation = useMemo(
    () => runOmnichannelSimulation(simulationInput, customPricesOverride),
    [simulationInput, customPricesOverride],
  );

  const siteChannel = simulation.channels.find((c) => c.channel === "site")!;
  const detailChannel: ChannelSimulationResult =
    simulation.channels.find((c) => c.channel === selectedChannelDetail) || siteChannel;

  const activeMlAlert =
    mode === "reverse"
      ? simulation.mlTrapAlert
      : simulation.unifiedMarketplace.mlTrapAlert || simulation.mlTrapAlert;

  const applyFactoryPreset = (
    collectionKey: string,
    piece: "la1" | "la2" | "gn2" | "pg2" | "kit6",
  ) => {
    const col = SHEET_COSTS_CATALOG[collectionKey];
    if (!col) return;
    setSelectedCollection(collectionKey);
    setSelectedCatalogCurrentPrices(null);

    if (piece === "la1") {
      setItemLabel(`Lugar Americano ${col.title} (Avulso)`);
      setUnitCost(col.lugar_americano.unit);
      setKitMultiplier(1);
    } else if (piece === "la2") {
      setItemLabel(`Lugar Americano ${col.title} (Kit 2 un)`);
      setUnitCost(col.lugar_americano.unit);
      setKitMultiplier(2);
    } else if (piece === "gn2") {
      setItemLabel(`Guardanapo ${col.title} (Kit 2 un)`);
      setUnitCost(col.guardanapo.unit);
      setKitMultiplier(2);
    } else if (piece === "pg2") {
      setItemLabel(`Porta Guardanapo ${col.title} (Kit 2 un)`);
      setUnitCost(col.porta_guardanapo.unit);
      setKitMultiplier(2);
    } else {
      setItemLabel(`Kit Completo 6 Peças — ${col.title}`);
      setUnitCost(col.kit_completo_6pecas);
      setKitMultiplier(1);
    }
  };

  const applyCatalogProduct = (prod: ProductProfitSummary) => {
    const inferredUnitCost =
      prod.units_sold > 0 && prod.total_cost > 0
        ? Number((prod.total_cost / prod.units_sold).toFixed(2))
        : 0;
    setItemLabel(prod.name.replace(/<br\s*\/?>/gi, " - "));
    setUnitCost(inferredUnitCost);
    setKitMultiplier(1);
    setSelectedCatalogCurrentPrices({
      site: prod.base_price,
      channelAvg: prod.unit_avg_price,
      channelName: prod.main_channel,
    });
    if (prod.base_price && prod.base_price > 0) {
      setTestSitePrice(Number(prod.base_price.toFixed(2)));
    }
    if (prod.channel_listing_price && prod.channel_listing_price > 0) {
      setTestMarketplacePrice(Number(prod.channel_listing_price.toFixed(2)));
    } else if (prod.unit_avg_price && prod.unit_avg_price > 0) {
      setTestMarketplacePrice(Number(prod.unit_avg_price.toFixed(2)));
    }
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

  const handleCopySummary = () => {
    const lines = [
      `📊 *Planejamento de Preços — Mesa & Graça*`,
      `Produto: ${itemLabel}`,
      `Custo Total: ${money(totalProductCost + extraPackagingCost)}`,
      couponPercent > 0 || adsPercent > 0
        ? `Cenário: Cupom ${couponPercent}% | Ads ${adsPercent}% | Imposto ${taxConfig.taxPercent}%`
        : `Imposto considerado: ${taxConfig.taxPercent}%`,
      ``,
      `🛒 *Loja Virtual (Site):* ${money(siteChannel.suggestedPrice)} → Lucro ${money(siteChannel.netProfit)} (${pct(siteChannel.netMarginPercent)})`,
      `🏷️ *Preço Único Marketplaces:* ${money(simulation.unifiedMarketplace.unifiedPrice)}`,
      ...simulation.unifiedMarketplace.results.map(
        (r) => `   • ${r.label}: Lucro ${money(r.netProfit)} (${pct(r.netMarginPercent)})`,
      ),
      ``,
      ...simulation.channels
        .filter((c) => c.channel === "promo" || c.channel === "atacado")
        .map(
          (c) =>
            `• ${c.label}: ${money(c.suggestedPrice)} → Lucro ${money(c.netProfit)} (${pct(c.netMarginPercent)})`,
        ),
    ];
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      navigator.clipboard.writeText(lines.join("\n")).then(() => {
        setCopiedSummary(true);
        setTimeout(() => setCopiedSummary(false), 2500);
      });
    }
  };

  return (
    <div className="space-y-6">
      {/* Cabeçalho & Seletor de Modo */}
      <div className="bg-white rounded-2xl border border-stone-200/90 shadow-xs p-5 sm:p-6">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-lg sm:text-xl font-extrabold text-stone-900 tracking-tight">
                Planejador Inteligente de Preços
              </h2>
              <span className="text-[10px] font-bold uppercase tracking-wider px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200">
                Omnichannel
              </span>
            </div>
            <p className="text-xs sm:text-sm text-stone-500 mt-1">
              Calcule em segundos o preço ideal para lucrar no Site e nos Marketplaces — ou teste um preço que você já tem em mente.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Alternador de Modo */}
            <div className="inline-flex items-center bg-stone-100 p-1 rounded-xl border border-stone-200 text-xs font-semibold">
              <button
                type="button"
                onClick={() => setMode("discover")}
                className={`px-3 py-1.5 min-h-[36px] rounded-lg transition cursor-pointer ${
                  mode === "discover"
                    ? "bg-amber-950 text-white shadow-xs font-bold"
                    : "text-stone-600 hover:text-stone-900"
                }`}
              >
                🎯 Descobrir Preço Ideal
              </button>
              <button
                type="button"
                onClick={() => {
                  setTestSitePrice(siteChannel.suggestedPrice);
                  setTestMarketplacePrice(simulation.unifiedMarketplace.unifiedPrice);
                  setMode("reverse");
                }}
                className={`px-3 py-1.5 min-h-[36px] rounded-lg transition cursor-pointer ${
                  mode === "reverse"
                    ? "bg-amber-950 text-white shadow-xs font-bold"
                    : "text-stone-600 hover:text-stone-900"
                }`}
              >
                🔍 Testar um Preço
              </button>
            </div>

            <button
              type="button"
              onClick={() => setShowTaxSettings((prev) => !prev)}
              className={`text-xs font-semibold px-3 py-1.5 min-h-[38px] rounded-xl border transition cursor-pointer ${
                showTaxSettings
                  ? "bg-amber-50 border-amber-300 text-amber-950"
                  : "bg-white border-stone-200 text-stone-700 hover:bg-stone-50"
              }`}
            >
              ⚙️ Taxas &amp; Impostos
            </button>

            <button
              type="button"
              onClick={handleCopySummary}
              className="text-xs font-semibold px-3.5 py-1.5 min-h-[38px] rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white transition shadow-2xs cursor-pointer"
            >
              {copiedSummary ? "✓ Copiado!" : "📋 Copiar Resumo"}
            </button>
          </div>
        </div>

        {/* Painel Recolhível de Taxas & Impostos */}
        {showTaxSettings && (
          <div className="mt-5 pt-5 border-t border-stone-200 bg-stone-50/70 rounded-xl p-4">
            <div className="flex items-center justify-between gap-2 mb-3">
              <div>
                <h3 className="text-xs font-bold uppercase tracking-wider text-stone-700">
                  Parâmetros de Taxas, Impostos e Frete das Plataformas
                </h3>
                <p className="text-[11px] text-stone-500">
                  Ajuste qualquer valor caso mude o regime tributário ou a tabela de comissão de algum canal.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setTaxConfig({ ...DEFAULT_PRICING_TAX_CONFIG })}
                className="text-[11px] font-semibold text-amber-900 hover:underline cursor-pointer"
              >
                Restaurar padrões
              </button>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 text-xs">
              <label className="block">
                <span className="text-[10px] font-bold text-stone-500 uppercase">Imposto (%)</span>
                <input
                  type="number"
                  step="0.5"
                  value={taxConfig.taxPercent}
                  onChange={(e) => setTaxConfig({ ...taxConfig, taxPercent: Math.max(0, Number(e.target.value)) })}
                  className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 font-mono text-stone-900"
                />
              </label>
              <label className="block">
                <span className="text-[10px] font-bold text-stone-500 uppercase">Site Gateway (%)</span>
                <input
                  type="number"
                  step="0.5"
                  value={taxConfig.siteGatewayPercent}
                  onChange={(e) => setTaxConfig({ ...taxConfig, siteGatewayPercent: Math.max(0, Number(e.target.value)) })}
                  className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 font-mono text-stone-900"
                />
              </label>
              <label className="block">
                <span className="text-[10px] font-bold text-stone-500 uppercase">Shopee (%)</span>
                <input
                  type="number"
                  step="0.5"
                  value={taxConfig.shopeeCommissionPercent}
                  onChange={(e) => setTaxConfig({ ...taxConfig, shopeeCommissionPercent: Math.max(0, Number(e.target.value)) })}
                  className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 font-mono text-stone-900"
                />
              </label>
              <label className="block">
                <span className="text-[10px] font-bold text-stone-500 uppercase">Shopee Fixa (R$)</span>
                <input
                  type="number"
                  step="0.5"
                  value={taxConfig.shopeeFixedFee}
                  onChange={(e) => setTaxConfig({ ...taxConfig, shopeeFixedFee: Math.max(0, Number(e.target.value)) })}
                  className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 font-mono text-stone-900"
                />
              </label>
              <label className="block">
                <span className="text-[10px] font-bold text-stone-500 uppercase">ML Comissão (%)</span>
                <input
                  type="number"
                  step="0.5"
                  value={taxConfig.mlCommissionPercent}
                  onChange={(e) => setTaxConfig({ ...taxConfig, mlCommissionPercent: Math.max(0, Number(e.target.value)) })}
                  className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 font-mono text-stone-900"
                />
              </label>
              <label className="block">
                <span className="text-[10px] font-bold text-stone-500 uppercase">ML Fixa &lt;79 (R$)</span>
                <input
                  type="number"
                  step="0.5"
                  value={taxConfig.mlFixedFeeUnder79}
                  onChange={(e) => setTaxConfig({ ...taxConfig, mlFixedFeeUnder79: Math.max(0, Number(e.target.value)) })}
                  className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 font-mono text-stone-900"
                />
              </label>
              <label className="block">
                <span className="text-[10px] font-bold text-stone-500 uppercase">ML Frete ≥79 (R$)</span>
                <input
                  type="number"
                  step="0.5"
                  value={taxConfig.mlFreeShippingOver79}
                  onChange={(e) => setTaxConfig({ ...taxConfig, mlFreeShippingOver79: Math.max(0, Number(e.target.value)) })}
                  className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 font-mono text-stone-900"
                />
              </label>
              <label className="block">
                <span className="text-[10px] font-bold text-stone-500 uppercase">TikTok (%)</span>
                <input
                  type="number"
                  step="0.5"
                  value={taxConfig.tiktokCommissionPercent}
                  onChange={(e) => setTaxConfig({ ...taxConfig, tiktokCommissionPercent: Math.max(0, Number(e.target.value)) })}
                  className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 font-mono text-stone-900"
                />
              </label>
              <label className="block">
                <span className="text-[10px] font-bold text-stone-500 uppercase">TikTok Fixa (R$)</span>
                <input
                  type="number"
                  step="0.5"
                  value={taxConfig.tiktokFixedFee}
                  onChange={(e) => setTaxConfig({ ...taxConfig, tiktokFixedFee: Math.max(0, Number(e.target.value)) })}
                  className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 font-mono text-stone-900"
                />
              </label>
              <label className="block">
                <span className="text-[10px] font-bold text-stone-500 uppercase">Atacado Desc. (%)</span>
                <input
                  type="number"
                  step="1"
                  value={taxConfig.atacadoDiscountPercent}
                  onChange={(e) => setTaxConfig({ ...taxConfig, atacadoDiscountPercent: Math.max(0, Number(e.target.value)) })}
                  className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 font-mono text-stone-900"
                />
              </label>
            </div>
          </div>
        )}
      </div>

      {/* Corpo Principal: 2 Colunas (Inputs à esquerda · Resultados à direita) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* COLUNA ESQUERDA: PASSOS 1 E 2 */}
        <div className="lg:col-span-5 space-y-5">
          {/* PASSO 1: PRODUTO E CUSTO */}
          <div className="bg-white rounded-2xl border border-stone-200/90 shadow-xs p-5 space-y-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-extrabold uppercase tracking-wider text-amber-950">
                1. Produto &amp; Custo Real
              </span>
              <span className="text-[11px] font-semibold text-stone-500">
                Custo do anúncio: <strong className="text-stone-900">{money(totalProductCost + extraPackagingCost)}</strong>
              </span>
            </div>

            {/* Origem do produto */}
            <div className="grid grid-cols-3 gap-1.5 bg-stone-100 p-1 rounded-xl text-[11px] font-semibold">
              <button
                type="button"
                onClick={() => setSourceMode("factory")}
                className={`py-1.5 px-2 rounded-lg transition cursor-pointer ${
                  sourceMode === "factory" ? "bg-white text-stone-900 shadow-2xs font-bold" : "text-stone-500 hover:text-stone-800"
                }`}
              >
                🧵 Fábrica (27)
              </button>
              <button
                type="button"
                onClick={() => setSourceMode("catalog")}
                className={`py-1.5 px-2 rounded-lg transition cursor-pointer ${
                  sourceMode === "catalog" ? "bg-white text-stone-900 shadow-2xs font-bold" : "text-stone-500 hover:text-stone-800"
                }`}
              >
                📦 Catálogo
              </button>
              <button
                type="button"
                onClick={() => {
                  setSourceMode("custom");
                  setSelectedCatalogCurrentPrices(null);
                }}
                className={`py-1.5 px-2 rounded-lg transition cursor-pointer ${
                  sourceMode === "custom" ? "bg-white text-stone-900 shadow-2xs font-bold" : "text-stone-500 hover:text-stone-800"
                }`}
              >
                ✏️ Novo Item
              </button>
            </div>

            {/* Seletor das 27 Coleções da Fábrica */}
            {sourceMode === "factory" && (
              <div className="space-y-2.5 bg-amber-50/40 border border-amber-200/70 rounded-xl p-3">
                <label className="block">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-stone-500">
                    Escolha a Coleção da Planilha Oficial:
                  </span>
                  <select
                    value={selectedCollection}
                    onChange={(e) => applyFactoryPreset(e.target.value, "la2")}
                    className="mt-1 w-full text-xs font-semibold bg-white border border-stone-300 rounded-lg px-2.5 py-2 text-stone-900 focus:outline-none focus:ring-1 focus:ring-amber-950"
                  >
                    {collectionKeys.map((key) => (
                      <option key={key} value={key}>
                        {SHEET_COSTS_CATALOG[key].title}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {(
                    [
                      { id: "la1", label: "LA (1 un)" },
                      { id: "la2", label: "LA (Kit 2)" },
                      { id: "gn2", label: "Guardanapo (Kit 2)" },
                      { id: "pg2", label: "Porta Guard. (Kit 2)" },
                      { id: "kit6", label: "✨ Kit 6 Peças" },
                    ] as const
                  ).map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => applyFactoryPreset(selectedCollection, preset.id)}
                      className="text-[11px] font-semibold px-2.5 py-1 rounded-lg bg-white border border-amber-200 hover:bg-amber-100 text-amber-950 transition cursor-pointer"
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Seletor de Produtos já Cadastrados no Catálogo */}
            {sourceMode === "catalog" && (
              <div className="space-y-2 bg-stone-50 border border-stone-200 rounded-xl p-3">
                <input
                  type="text"
                  placeholder="Buscar produto já vendido (nome ou SKU)..."
                  value={catalogSearch}
                  onChange={(e) => setCatalogSearch(e.target.value)}
                  className="w-full text-xs bg-white border border-stone-300 rounded-lg px-3 py-2 text-stone-900 placeholder:text-stone-400 focus:outline-none focus:ring-1 focus:ring-amber-950"
                />
                <div className="max-h-40 overflow-y-auto divide-y divide-stone-100 bg-white rounded-lg border border-stone-200">
                  {filteredCatalogItems.length > 0 ? (
                    filteredCatalogItems.map((prod) => (
                      <button
                        key={`${prod.sku}-${prod.product_id}`}
                        type="button"
                        onClick={() => applyCatalogProduct(prod)}
                        className="w-full text-left px-3 py-2 hover:bg-amber-50/70 transition flex items-center justify-between gap-2 cursor-pointer"
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-stone-800 truncate">
                            {prod.name.replace(/<br\s*\/?>/gi, " - ")}
                          </div>
                          <div className="text-[10px] text-stone-500 font-mono">
                            {prod.sku} · {prod.units_sold} un vendidas
                          </div>
                        </div>
                        <span className="text-[11px] font-bold text-stone-700 whitespace-nowrap">
                          {prod.units_sold > 0 && prod.total_cost > 0
                            ? money(prod.total_cost / prod.units_sold)
                            : "S/ custo"}
                        </span>
                      </button>
                    ))
                  ) : (
                    <p className="text-xs text-stone-400 text-center py-3">Nenhum produto encontrado.</p>
                  )}
                </div>
              </div>
            )}

            {/* Nome + Custo Unitário + Multiplicador de Kit */}
            <div className="space-y-3">
              <label className="block">
                <span className="text-[11px] font-bold text-stone-600">Nome do Produto / Kit</span>
                <input
                  type="text"
                  value={itemLabel}
                  onChange={(e) => setItemLabel(e.target.value)}
                  className="mt-1 w-full text-xs font-semibold bg-stone-50 focus:bg-white border border-stone-300 rounded-lg px-3 py-2 text-stone-900 focus:outline-none focus:ring-1 focus:ring-amber-950"
                />
              </label>

              <div className="grid grid-cols-2 gap-3">
                <label className="block">
                  <span className="text-[11px] font-bold text-stone-600">Custo Unitário (R$)</span>
                  <input
                    type="number"
                    step="0.10"
                    min="0"
                    value={unitCost}
                    onChange={(e) => setUnitCost(Math.max(0, Number(e.target.value)))}
                    className="mt-1 w-full text-sm font-extrabold font-mono bg-amber-50/50 border border-amber-300 rounded-lg px-3 py-2 text-stone-900 focus:bg-white focus:outline-none focus:ring-1 focus:ring-amber-950"
                  />
                </label>

                <label className="block">
                  <span className="text-[11px] font-bold text-stone-600">Embalagem Extra (R$)</span>
                  <input
                    type="number"
                    step="0.50"
                    min="0"
                    value={extraPackagingCost}
                    onChange={(e) => setExtraPackagingCost(Math.max(0, Number(e.target.value)))}
                    className="mt-1 w-full text-sm font-bold font-mono bg-stone-50 border border-stone-300 rounded-lg px-3 py-2 text-stone-900 focus:bg-white focus:outline-none focus:ring-1 focus:ring-amber-950"
                  />
                </label>
              </div>

              {/* Montador rápido de Kit (diluição de taxa fixa!) */}
              <div>
                <div className="flex items-center justify-between mb-1">
                  <span className="text-[11px] font-bold text-stone-600">
                    Unidades neste Anúncio / Kit
                  </span>
                  <span className="text-[10px] text-emerald-700 font-semibold">
                    Kits diluem a taxa fixa do marketplace!
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  {[1, 2, 4, 6, 8].map((qty) => (
                    <button
                      key={qty}
                      type="button"
                      onClick={() => setKitMultiplier(qty)}
                      className={`flex-1 py-1.5 rounded-lg text-xs font-bold border transition cursor-pointer ${
                        kitMultiplier === qty
                          ? "bg-stone-900 text-white border-stone-900"
                          : "bg-stone-50 text-stone-700 border-stone-200 hover:bg-stone-100"
                      }`}
                    >
                      {qty} un
                    </button>
                  ))}
                </div>
              </div>

              {/* Sanfona opcional: Calculadora de Custo de Confecção */}
              <div className="border border-stone-200 rounded-xl overflow-hidden">
                <button
                  type="button"
                  onClick={() => setShowCraftCostBuilder((prev) => !prev)}
                  className="w-full px-3 py-2 bg-stone-50 hover:bg-stone-100 text-left text-[11px] font-bold text-stone-700 flex items-center justify-between cursor-pointer"
                >
                  <span>🧵 Montar custo de confecção (tecido, bordado, costura...)</span>
                  <span>{showCraftCostBuilder ? "▲" : "▼"}</span>
                </button>
                {showCraftCostBuilder && (
                  <div className="p-3 space-y-2.5 bg-white border-t border-stone-200">
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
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
                      ).map((field) => (
                        <label key={field.k} className="block">
                          <span className="text-[10px] text-stone-500 font-semibold">{field.label}</span>
                          <input
                            type="number"
                            step="0.10"
                            min="0"
                            value={craftParts[field.k]}
                            onChange={(e) =>
                              setCraftParts({ ...craftParts, [field.k]: Math.max(0, Number(e.target.value)) })
                            }
                            className="mt-0.5 w-full rounded border border-stone-300 px-2 py-1 font-mono text-xs"
                          />
                        </label>
                      ))}
                    </div>
                    <div className="flex items-center justify-between pt-2 border-t border-stone-100">
                      <span className="text-xs font-bold text-stone-700">
                        Soma unitária: <span className="text-amber-950 font-mono">{money(craftSum)}</span>
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setUnitCost(craftSum);
                          setShowCraftCostBuilder(false);
                        }}
                        className="text-xs font-bold px-3 py-1 rounded-lg bg-amber-950 hover:bg-amber-900 text-white cursor-pointer"
                      >
                        Aplicar custo
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* PASSO 2: META DE LUCRO OU PREÇO DE TESTE */}
          <div className="bg-white rounded-2xl border border-stone-200/90 shadow-xs p-5 space-y-4">
            <span className="text-xs font-extrabold uppercase tracking-wider text-amber-950 block">
              {mode === "discover" ? "2. Quanto Você Quer Lucrar?" : "2. Preços que Você Quer Testar"}
            </span>

            {mode === "discover" ? (
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-1.5 bg-stone-100 p-1 rounded-xl text-xs font-semibold">
                  <button
                    type="button"
                    onClick={() => setGoalMode("margin")}
                    className={`py-1.5 rounded-lg transition cursor-pointer ${
                      goalMode === "margin" ? "bg-white text-stone-900 shadow-2xs font-bold" : "text-stone-500"
                    }`}
                  >
                    Por Margem (%)
                  </button>
                  <button
                    type="button"
                    onClick={() => setGoalMode("profit")}
                    className={`py-1.5 rounded-lg transition cursor-pointer ${
                      goalMode === "profit" ? "bg-white text-stone-900 shadow-2xs font-bold" : "text-stone-500"
                    }`}
                  >
                    Por Lucro no Bolso (R$)
                  </button>
                </div>

                {goalMode === "margin" ? (
                  <div className="space-y-3">
                    <div>
                      <div className="flex items-center justify-between text-xs mb-1">
                        <span className="font-bold text-stone-700">Meta na Loja Virtual (Site)</span>
                        <span className="font-extrabold text-sky-700 font-mono">{targetSiteMarginPercent}%</span>
                      </div>
                      <input
                        type="range"
                        min="15"
                        max="65"
                        step="1"
                        value={targetSiteMarginPercent}
                        onChange={(e) => setTargetSiteMarginPercent(Number(e.target.value))}
                        className="w-full accent-sky-700 cursor-pointer"
                      />
                      <div className="flex justify-between gap-1.5 mt-1">
                        {[30, 40, 50].map((v) => (
                          <button
                            key={v}
                            type="button"
                            onClick={() => setTargetSiteMarginPercent(v)}
                            className={`text-[10px] font-bold px-2 py-0.5 rounded border cursor-pointer ${
                              targetSiteMarginPercent === v
                                ? "bg-sky-700 text-white border-sky-700"
                                : "bg-stone-50 text-stone-600 border-stone-200"
                            }`}
                          >
                            {v}%
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="pt-2 border-t border-stone-100">
                      <div className="flex items-center justify-between text-xs mb-1">
                        <span className="font-bold text-stone-700">Meta nos Marketplaces</span>
                        <span className="font-extrabold text-emerald-700 font-mono">{targetMarketplaceMarginPercent}%</span>
                      </div>
                      <input
                        type="range"
                        min="10"
                        max="50"
                        step="1"
                        value={targetMarketplaceMarginPercent}
                        onChange={(e) => setTargetMarketplaceMarginPercent(Number(e.target.value))}
                        className="w-full accent-emerald-700 cursor-pointer"
                      />
                      <div className="flex justify-between gap-1.5 mt-1">
                        {[25, 30, 35].map((v) => (
                          <button
                            key={v}
                            type="button"
                            onClick={() => setTargetMarketplaceMarginPercent(v)}
                            className={`text-[10px] font-bold px-2 py-0.5 rounded border cursor-pointer ${
                              targetMarketplaceMarginPercent === v
                                ? "bg-emerald-700 text-white border-emerald-700"
                                : "bg-stone-50 text-stone-600 border-stone-200"
                            }`}
                          >
                            {v}%
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                ) : (
                  <label className="block">
                    <span className="text-xs font-bold text-stone-700">
                      Quero colocar limpo no bolso por venda (R$):
                    </span>
                    <input
                      type="number"
                      step="1"
                      min="1"
                      value={targetProfitBrl}
                      onChange={(e) => setTargetProfitBrl(Math.max(0, Number(e.target.value)))}
                      className="mt-1.5 w-full text-base font-extrabold font-mono bg-emerald-50/50 border border-emerald-300 rounded-lg px-3 py-2 text-emerald-950 focus:bg-white focus:outline-none"
                    />
                  </label>
                )}

                {/* Regra de arredondamento */}
                <div className="pt-2 border-t border-stone-100">
                  <span className="text-[11px] font-bold text-stone-600 block mb-1.5">
                    Arredondamento Comercial
                  </span>
                  <div className="grid grid-cols-3 gap-1.5 text-[11px] font-bold">
                    {(
                      [
                        { id: "90", label: "Terminar ,90" },
                        { id: "10", label: "Múltiplo ,10" },
                        { id: "exact", label: "Exato" },
                      ] as const
                    ).map((r) => (
                      <button
                        key={r.id}
                        type="button"
                        onClick={() => setRoundingMode(r.id)}
                        className={`py-1.5 rounded-lg border transition cursor-pointer ${
                          roundingMode === r.id
                            ? "bg-amber-950 text-white border-amber-950"
                            : "bg-stone-50 text-stone-700 border-stone-200 hover:bg-stone-100"
                        }`}
                      >
                        {r.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-3">
                <label className="block">
                  <span className="text-[11px] font-bold text-stone-600">Preço no Site (R$)</span>
                  <input
                    type="number"
                    step="0.10"
                    min="0"
                    value={testSitePrice}
                    onChange={(e) => setTestSitePrice(Math.max(0, Number(e.target.value)))}
                    className="mt-1 w-full text-base font-extrabold font-mono bg-sky-50/60 border border-sky-300 rounded-lg px-3 py-2 text-sky-950 focus:bg-white focus:outline-none"
                  />
                </label>
                <label className="block">
                  <span className="text-[11px] font-bold text-stone-600">Preço nos Marketplaces (R$)</span>
                  <input
                    type="number"
                    step="0.10"
                    min="0"
                    value={testMarketplacePrice}
                    onChange={(e) => setTestMarketplacePrice(Math.max(0, Number(e.target.value)))}
                    className="mt-1 w-full text-base font-extrabold font-mono bg-amber-50/60 border border-amber-300 rounded-lg px-3 py-2 text-amber-950 focus:bg-white focus:outline-none"
                  />
                </label>
              </div>
            )}
          </div>

          {/* PASSO 3 (OPCIONAL): SIMULADOR "E SE?" (CUPOM, ADS, FRETE SITE) */}
          <div className="bg-white rounded-2xl border border-stone-200/90 shadow-xs p-5 space-y-3.5">
            <span className="text-xs font-extrabold uppercase tracking-wider text-stone-600 block">
              3. Simulador &ldquo;E se?&rdquo; (Promoções &amp; Ads)
            </span>

            <div>
              <span className="text-[11px] font-bold text-stone-600 block mb-1">
                Cupom / Desconto da Loja: <strong className="text-amber-900">{couponPercent}%</strong>
              </span>
              <div className="grid grid-cols-4 gap-1.5 text-xs font-bold">
                {[0, 5, 10, 15].map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setCouponPercent(c)}
                    className={`py-1.5 rounded-lg border transition cursor-pointer ${
                      couponPercent === c
                        ? "bg-amber-900 text-white border-amber-900"
                        : "bg-stone-50 text-stone-700 border-stone-200 hover:bg-stone-100"
                    }`}
                  >
                    {c === 0 ? "Sem cupom" : `${c}% OFF`}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <span className="text-[11px] font-bold text-stone-600 block mb-1">
                Verba de Anúncios (Ads / TACOS): <strong className="text-amber-900">{adsPercent}%</strong>
              </span>
              <div className="grid grid-cols-4 gap-1.5 text-xs font-bold">
                {[0, 5, 8, 12].map((a) => (
                  <button
                    key={a}
                    type="button"
                    onClick={() => setAdsPercent(a)}
                    className={`py-1.5 rounded-lg border transition cursor-pointer ${
                      adsPercent === a
                        ? "bg-amber-900 text-white border-amber-900"
                        : "bg-stone-50 text-stone-700 border-stone-200 hover:bg-stone-100"
                    }`}
                  >
                    {a === 0 ? "0% Ads" : `${a}%`}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <span className="text-[11px] font-bold text-stone-600 block mb-1">
                Frete Grátis subsidiado pela loja no Site:{" "}
                <strong className="text-amber-900">{money(taxConfig.siteSubsidizedShipping)}</strong>
              </span>
              <div className="grid grid-cols-4 gap-1.5 text-xs font-bold">
                {[0, 10, 15, 20].map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => setTaxConfig({ ...taxConfig, siteSubsidizedShipping: s })}
                    className={`py-1.5 rounded-lg border transition cursor-pointer ${
                      taxConfig.siteSubsidizedShipping === s
                        ? "bg-sky-700 text-white border-sky-700"
                        : "bg-stone-50 text-stone-700 border-stone-200 hover:bg-stone-100"
                    }`}
                  >
                    {s === 0 ? "Cliente paga" : `R$ ${s}`}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>

        {/* COLUNA DIREITA: RESULTADOS VISUAIS & TABELA COMPARATIVA */}
        <div className="lg:col-span-7 space-y-5">
          {/* ALERTA INTELIGENTE DA ARMADILHA DOS R$ 79 NO MERCADO LIVRE */}
          {activeMlAlert && (
            <div className="bg-amber-50 border-2 border-amber-400 rounded-2xl p-4 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-1">
                <div className="text-xs font-extrabold text-amber-950 uppercase tracking-wide flex items-center gap-1.5">
                  <span>⚠️ Alerta: Armadilha dos R$ 79,00 no Mercado Livre!</span>
                </div>
                <p className="text-xs text-amber-900 leading-relaxed">
                  A <strong>{money(activeMlAlert.currentPrice)}</strong>, o frete grátis obrigatório de{" "}
                  <strong>{money(taxConfig.mlFreeShippingOver79)}</strong> reduz seu lucro para{" "}
                  <strong>{money(activeMlAlert.currentNetProfit)}</strong> ({pct(activeMlAlert.currentMarginPercent)}).
                  Baixando para <strong>{money(activeMlAlert.alternativePrice)}</strong>, você lucra{" "}
                  <strong className="text-emerald-800">{money(activeMlAlert.alternativeNetProfit)}</strong> (
                  {pct(activeMlAlert.alternativeMarginPercent)}) —{" "}
                  <strong className="text-emerald-800">+{money(activeMlAlert.profitGainIfLowered)} a mais no bolso!</strong>
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setTestSitePrice(siteChannel.suggestedPrice);
                  setTestMarketplacePrice(activeMlAlert.alternativePrice);
                  setMode("reverse");
                }}
                className="px-3.5 py-2 rounded-xl bg-amber-950 hover:bg-amber-900 text-white text-xs font-bold whitespace-nowrap flex-shrink-0 cursor-pointer"
              >
                Testar R$ 78,90
              </button>
            </div>
          )}

          {/* HERO CARDS: SITE vs PREÇO ÚNICO DE MARKETPLACES */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {/* Card Loja Virtual */}
            <div className="bg-white rounded-2xl border border-stone-200/90 shadow-xs p-5 flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-extrabold uppercase tracking-wider text-sky-800">
                    🛒 Loja Virtual (Site)
                  </span>
                  <span
                    className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${getHealthBadgeClasses(
                      siteChannel.health,
                    )}`}
                  >
                    {pct(siteChannel.netMarginPercent)} · {getHealthLabel(siteChannel.health)}
                  </span>
                </div>
                <div className="text-3xl font-extrabold text-stone-900 mt-2 tabular-nums">
                  {money(siteChannel.suggestedPrice)}
                </div>
                <p className="text-xs text-stone-500 mt-1">
                  Lucro limpo: <strong className="text-emerald-700">{money(siteChannel.netProfit)}</strong> · Markup{" "}
                  <strong>{siteChannel.markupMultiplier.toFixed(2)}x</strong>
                </p>
              </div>
              <div className="mt-4 pt-3 border-t border-stone-100 flex items-center justify-between text-[11px] text-stone-500">
                <span>Empate mínimo: <strong className="text-stone-800">{money(siteChannel.breakEvenPrice)}</strong></span>
                <span>Desc. máx.: <strong className="text-stone-800">{pct(siteChannel.maxSafeDiscountPercent)}</strong></span>
              </div>
            </div>

            {/* Card Preço Único Unificado de Marketplaces */}
            <div className="bg-emerald-950 text-white rounded-2xl border border-emerald-900 shadow-xs p-5 flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-extrabold uppercase tracking-wider text-emerald-300">
                    🏷️ Preço Único Marketplaces
                  </span>
                  <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-emerald-900 text-emerald-200 border border-emerald-700">
                    Base: {simulation.unifiedMarketplace.limitingChannelLabel}
                  </span>
                </div>
                <div className="text-3xl font-extrabold text-white mt-2 tabular-nums">
                  {money(simulation.unifiedMarketplace.unifiedPrice)}
                </div>
                <p className="text-[11px] text-emerald-200/90 mt-1">
                  Mesmo preço em todos os canais, garantindo lucro em cada um:
                </p>
              </div>

              <div className="mt-3 pt-3 border-t border-emerald-800/80 grid grid-cols-3 gap-1.5 text-center">
                {simulation.unifiedMarketplace.results.map((r) => (
                  <div key={r.channel} className="bg-emerald-900/60 rounded-lg p-1.5">
                    <div className="text-[10px] text-emerald-300 font-semibold truncate">{r.label}</div>
                    <div className="text-xs font-extrabold text-white tabular-nums">{money(r.netProfit)}</div>
                    <div className="text-[10px] text-emerald-200 font-mono">{pct(r.netMarginPercent)}</div>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Comparativo com preço praticado hoje (quando veio do catálogo) */}
          {selectedCatalogCurrentPrices && (selectedCatalogCurrentPrices.site || selectedCatalogCurrentPrices.channelAvg) && (
            <div className="bg-sky-50/70 border border-sky-200 rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-bold text-sky-950">
                📌 Referência atual deste produto na loja:
              </span>
              <div className="flex flex-wrap items-center gap-3 text-sky-900">
                {selectedCatalogCurrentPrices.site && (
                  <span>
                    Site hoje: <strong>{money(selectedCatalogCurrentPrices.site)}</strong>
                  </span>
                )}
                {selectedCatalogCurrentPrices.channelAvg && (
                  <span>
                    Média {selectedCatalogCurrentPrices.channelName}:{" "}
                    <strong>{money(selectedCatalogCurrentPrices.channelAvg)}</strong>
                  </span>
                )}
              </div>
            </div>
          )}

          {/* TABELA COMPARATIVA COMPLETA POR CANAL */}
          <div className="bg-white rounded-2xl border border-stone-200/90 shadow-xs overflow-hidden">
            <div className="px-5 py-4 border-b border-stone-100 flex items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-extrabold text-stone-900">
                  Comparativo Completo por Canal de Venda
                </h3>
                <p className="text-[11px] text-stone-500">
                  Clique em qualquer canal abaixo para abrir a Esteira do Dinheiro detalhada.
                </p>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-stone-50 border-b border-stone-200 text-[10px] uppercase tracking-wider text-stone-500">
                  <tr>
                    <th className="text-left py-2.5 px-4 font-bold">Canal</th>
                    <th className="text-right py-2.5 px-3 font-bold">Preço</th>
                    <th className="text-right py-2.5 px-3 font-bold">Taxas/Imp/Frete</th>
                    <th className="text-right py-2.5 px-3 font-bold">Lucro Limpo</th>
                    <th className="text-center py-2.5 px-3 font-bold">Margem</th>
                    <th className="text-right py-2.5 px-4 font-bold">Mín. Empate</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100">
                  {simulation.channels.map((ch) => {
                    const isSelected = ch.channel === selectedChannelDetail;
                    return (
                      <tr
                        key={ch.channel}
                        onClick={() => setSelectedChannelDetail(ch.channel)}
                        className={`cursor-pointer transition ${
                          isSelected ? "bg-amber-50/70" : "hover:bg-stone-50"
                        }`}
                      >
                        <td className="py-3 px-4">
                          <div className="flex items-center gap-2">
                            <span className={`w-2 h-2 rounded-full flex-shrink-0 ${getChannelDotClass(ch.channel)}`} />
                            <div>
                              <div className="font-bold text-stone-900">{ch.label}</div>
                              <div className="text-[10px] text-stone-400">{ch.ruleNote}</div>
                            </div>
                          </div>
                        </td>
                        <td className="py-3 px-3 text-right font-extrabold text-stone-900 tabular-nums whitespace-nowrap">
                          {money(ch.suggestedPrice)}
                        </td>
                        <td className="py-3 px-3 text-right text-rose-700 font-semibold tabular-nums whitespace-nowrap">
                          -{money(ch.totalDeductions)}
                        </td>
                        <td
                          className={`py-3 px-3 text-right font-extrabold tabular-nums whitespace-nowrap ${
                            ch.netProfit >= 0 ? "text-emerald-700" : "text-rose-700"
                          }`}
                        >
                          {money(ch.netProfit)}
                        </td>
                        <td className="py-3 px-3 text-center whitespace-nowrap">
                          <span
                            className={`inline-block text-[11px] font-bold px-2 py-0.5 rounded-full border tabular-nums ${getHealthBadgeClasses(
                              ch.health,
                            )}`}
                          >
                            {pct(ch.netMarginPercent)}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-right font-mono text-stone-600 tabular-nums whitespace-nowrap">
                          {money(ch.breakEvenPrice)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* ESTEIRA VISUAL DO DINHEIRO DO CANAL SELECIONADO */}
          <div className="bg-white rounded-2xl border border-stone-200/90 shadow-xs p-5">
            <div className="flex items-center justify-between gap-2 mb-3">
              <div>
                <h3 className="text-xs font-extrabold uppercase tracking-wider text-stone-600">
                  Para onde vai cada real em: <span className="text-amber-950">{detailChannel.label}</span>
                </h3>
                <p className="text-[11px] text-stone-500">
                  Decomposição transparente de 1 venda de <strong>{itemLabel}</strong>.
                </p>
              </div>
              <span
                className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full border ${getHealthBadgeClasses(
                  detailChannel.health,
                )}`}
              >
                Margem {pct(detailChannel.netMarginPercent)}
              </span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
              <div className="bg-stone-50 border border-stone-200 rounded-xl p-3">
                <span className="text-[10px] font-bold uppercase text-stone-500 block">1. Cliente Paga</span>
                <div className="text-base font-extrabold text-stone-900 mt-1 tabular-nums">
                  {money(detailChannel.effectivePrice)}
                </div>
                <span className="text-[10px] text-stone-400 block">
                  {couponPercent > 0 && detailChannel.channel !== "atacado"
                    ? `Vitrine ${money(detailChannel.suggestedPrice)}`
                    : "Preço cheio"}
                </span>
              </div>

              <div className="bg-stone-50 border border-stone-200 rounded-xl p-3">
                <span className="text-[10px] font-bold uppercase text-stone-500 block">2. Custo / Fábrica</span>
                <div className="text-base font-extrabold text-stone-800 mt-1 tabular-nums">
                  -{money(detailChannel.totalCost)}
                </div>
                <span className="text-[10px] text-stone-400 block">
                  {detailChannel.effectivePrice > 0
                    ? pct((detailChannel.totalCost / detailChannel.effectivePrice) * 100)
                    : "0%"}{" "}
                  da venda
                </span>
              </div>

              <div className="bg-orange-50/50 border border-orange-200/80 rounded-xl p-3">
                <span className="text-[10px] font-bold uppercase text-orange-900 block">3. Canal + Frete</span>
                <div className="text-base font-extrabold text-orange-900 mt-1 tabular-nums">
                  -{money(detailChannel.commissionAmount + detailChannel.fixedFeeAmount + detailChannel.shippingCost)}
                </div>
                <span className="text-[10px] text-orange-800/80 block">
                  Com. {money(detailChannel.commissionAmount)}
                  {detailChannel.fixedFeeAmount > 0 ? ` + Fixa ${money(detailChannel.fixedFeeAmount)}` : ""}
                  {detailChannel.shippingCost > 0 ? ` + Frete ${money(detailChannel.shippingCost)}` : ""}
                </span>
              </div>

              <div className="bg-stone-50 border border-stone-200 rounded-xl p-3">
                <span className="text-[10px] font-bold uppercase text-stone-500 block">4. Imposto + Ads</span>
                <div className="text-base font-extrabold text-stone-800 mt-1 tabular-nums">
                  -{money(detailChannel.taxAmount + detailChannel.adsAmount)}
                </div>
                <span className="text-[10px] text-stone-400 block">
                  Imp. {money(detailChannel.taxAmount)}
                  {detailChannel.adsAmount > 0 ? ` + Ads ${money(detailChannel.adsAmount)}` : ""}
                </span>
              </div>

              <div
                className={`rounded-xl p-3 border ${
                  detailChannel.netProfit >= 0
                    ? "bg-emerald-700 border-emerald-800 text-white"
                    : "bg-rose-700 border-rose-800 text-white"
                }`}
              >
                <span className="text-[10px] font-bold uppercase text-white/80 block">5. Lucro no Bolso</span>
                <div className="text-base font-extrabold text-white mt-1 tabular-nums">
                  {money(detailChannel.netProfit)}
                </div>
                <span className="text-[10px] text-white/80 block">
                  Desc. máx. seguro: {pct(detailChannel.maxSafeDiscountPercent)}
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
