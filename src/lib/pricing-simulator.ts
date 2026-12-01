/**
 * Motor matemático puro de simulação e formação de preços omnichannel para a Mesa & Graça.
 *
 * @description
 * Calcula preços ideais por meta de margem (%) ou lucro líquido (R$), realiza raio-X
 * reverso de preços definidos pelo usuário, detecta automaticamente a armadilha do degrau
 * de R$ 79,00 do Mercado Livre (frete grátis obrigatório) e propõe o Preço Único Unificado
 * para todos os marketplaces.
 *
 * @category Pricing
 * @since v3.5.0
 */

export type PricingChannelKey =
  | "site"
  | "promo"
  | "atacado"
  | "shopee"
  | "mercadolivre"
  | "tiktok";

export type PricingGoalMode = "margin" | "profit";
export type RoundingMode = "90" | "10" | "exact";
export type MarginHealthZone = "healthy" | "warning" | "danger";

export interface PricingTaxConfig {
  /** Imposto sobre faturamento (ex: Simples Nacional %) */
  taxPercent: number;
  /** Taxa de gateway / cartão na Loja Virtual (%) */
  siteGatewayPercent: number;
  /** Taxa fixa por transação na Loja Virtual (R$) */
  siteFixedFee: number;
  /** Frete subsidiado pela loja na Loja Virtual (R$) */
  siteSubsidizedShipping: number;
  /** Comissão total da Shopee com programa Frete Grátis (%) */
  shopeeCommissionPercent: number;
  /** Taxa fixa por item/anúncio vendido na Shopee (R$) */
  shopeeFixedFee: number;
  /** Comissão do Mercado Livre (%) */
  mlCommissionPercent: number;
  /** Taxa fixa do Mercado Livre para anúncios abaixo de R$ 79 (R$) */
  mlFixedFeeUnder79: number;
  /** Custo médio de frete grátis obrigatório no Mercado Livre para anúncios >= R$ 79 (R$) */
  mlFreeShippingOver79: number;
  /** Comissão do TikTok Shop (%) */
  tiktokCommissionPercent: number;
  /** Taxa fixa de transação do TikTok Shop (R$) */
  tiktokFixedFee: number;
  /** Desconto padrão do Grupo VIP sobre o preço do Site (%) */
  vipDiscountPercent: number;
  /** Desconto padrão do Atacado sobre o preço do Site (%) */
  atacadoDiscountPercent: number;
}

export interface PricingSimulationInput {
  /** Custo total dos produtos no anúncio/kit (R$) */
  productCost: number;
  /** Custo extra de embalagem/etiqueta/envio não incluso no custo unitário (R$) */
  extraPackagingCost: number;
  /** Meta de margem líquida desejada (%) para o Site */
  targetSiteMarginPercent: number;
  /** Meta de margem líquida desejada (%) para Marketplaces */
  targetMarketplaceMarginPercent: number;
  /** Meta de lucro líquido em reais (R$) quando goalMode === "profit" */
  targetProfitBrl: number;
  /** Modo de meta: por margem (%) ou por lucro em reais (R$) */
  goalMode: PricingGoalMode;
  /** Cupom ou desconto promocional da loja (%) */
  couponPercent: number;
  /** Verba de anúncios / TACOS embutida (%) */
  adsPercent: number;
  /** Regra de arredondamento comercial */
  roundingMode: RoundingMode;
  /** Parâmetros de taxas e impostos dos canais */
  config: PricingTaxConfig;
}

export interface ChannelSimulationResult {
  channel: PricingChannelKey;
  label: string;
  group: "direct" | "marketplace";
  /** Preço anunciado (vitrine) */
  suggestedPrice: number;
  /** Preço efetivo após cupom da loja */
  effectivePrice: number;
  /** Custo total de mercadoria + embalagem extra */
  totalCost: number;
  /** Comissão percentual em R$ */
  commissionAmount: number;
  /** Alíquota percentual da comissão (%) */
  commissionPercent: number;
  /** Taxa fixa do canal em R$ */
  fixedFeeAmount: number;
  /** Custo de frete suportado pelo vendedor em R$ */
  shippingCost: number;
  /** Imposto em R$ */
  taxAmount: number;
  /** Verba de anúncios (Ads) em R$ */
  adsAmount: number;
  /** Total retido em taxas + imposto + frete + ads (R$) */
  totalDeductions: number;
  /** Lucro líquido no bolso (R$) */
  netProfit: number;
  /** Margem líquida sobre o preço efetivo (%) */
  netMarginPercent: number;
  /** Markup sobre o custo (ex: 2.4x) */
  markupMultiplier: number;
  /** Preço mínimo de empate (lucro = R$ 0) */
  breakEvenPrice: number;
  /** Desconto máximo seguro (%) sobre o preço anunciado antes de empatar */
  maxSafeDiscountPercent: number;
  /** Semáforo de saúde financeira */
  health: MarginHealthZone;
  /** Observação contextual da regra aplicada */
  ruleNote: string;
}

export interface MlThresholdTrapAlert {
  triggered: boolean;
  currentPrice: number;
  currentNetProfit: number;
  currentMarginPercent: number;
  alternativePrice: number;
  alternativeNetProfit: number;
  alternativeMarginPercent: number;
  profitGainIfLowered: number;
}

export interface UnifiedMarketplaceSummary {
  unifiedPrice: number;
  limitingChannelLabel: string;
  results: ChannelSimulationResult[];
  mlTrapAlert: MlThresholdTrapAlert | null;
}

export const DEFAULT_PRICING_TAX_CONFIG: PricingTaxConfig = {
  taxPercent: 5.0,
  siteGatewayPercent: 3.5,
  siteFixedFee: 0.5,
  siteSubsidizedShipping: 0,
  shopeeCommissionPercent: 20.0,
  shopeeFixedFee: 4.5,
  mlCommissionPercent: 19.0,
  mlFixedFeeUnder79: 6.5,
  mlFreeShippingOver79: 21.5,
  tiktokCommissionPercent: 7.0,
  tiktokFixedFee: 2.0,
  vipDiscountPercent: 10.0,
  atacadoDiscountPercent: 15.0,
};

const CHANNEL_METADATA: Record<
  PricingChannelKey,
  { label: string; group: "direct" | "marketplace" }
> = {
  site: { label: "Loja Virtual (Site)", group: "direct" },
  promo: { label: "Grupo VIP", group: "direct" },
  atacado: { label: "Atacado / Lojistas", group: "direct" },
  shopee: { label: "Shopee", group: "marketplace" },
  mercadolivre: { label: "Mercado Livre", group: "marketplace" },
  tiktok: { label: "TikTok Shop", group: "marketplace" },
};

/**
 * Classifica a saúde da margem líquida no padrão semáforo da Mesa & Graça.
 *
 * @param {number} marginPercent - Margem líquida percentual
 * @returns {MarginHealthZone} "healthy" (>= 30%), "warning" (20%–29,9%) ou "danger" (< 20%)
 * @example
 * classifyMarginHealth(32.5) // "healthy"
 * @since v3.5.0
 * @category Pricing
 */
export function classifyMarginHealth(marginPercent: number): MarginHealthZone {
  if (marginPercent >= 30) return "healthy";
  if (marginPercent >= 20) return "warning";
  return "danger";
}

/**
 * Aplica o arredondamento comercial escolhido preservando a meta mínima de lucro.
 *
 * @param {number} rawPrice - Preço matemático bruto calculado
 * @param {RoundingMode} mode - "90" (termina em ,90), "10" (múltiplo de ,10) ou "exact"
 * @returns {number} Preço arredondado comercialmente
 * @example
 * applyCommercialRounding(32.15, "90") // 32.90
 * @since v3.5.0
 * @category Pricing
 */
export function applyCommercialRounding(rawPrice: number, mode: RoundingMode): number {
  if (!Number.isFinite(rawPrice) || rawPrice <= 0) return 0;
  if (mode === "90") {
    const rounded = Math.ceil(rawPrice - 0.9) + 0.9;
    return Number(Math.max(0.9, rounded).toFixed(2));
  }
  if (mode === "10") {
    return Number((Math.ceil(rawPrice * 10 - 1e-9) / 10).toFixed(2));
  }
  return Number(rawPrice.toFixed(2));
}

/**
 * Retorna as alíquotas e taxas fixas aplicáveis a um canal para um preço efetivo.
 */
function resolveChannelFeeRules(
  channel: PricingChannelKey,
  effectivePrice: number,
  config: PricingTaxConfig,
): {
  commissionPercent: number;
  fixedFee: number;
  shippingCost: number;
  ruleNote: string;
} {
  if (channel === "site") {
    return {
      commissionPercent: config.siteGatewayPercent,
      fixedFee: config.siteFixedFee,
      shippingCost: config.siteSubsidizedShipping,
      ruleNote: `Gateway ${config.siteGatewayPercent.toFixed(1)}% + R$ ${config.siteFixedFee.toFixed(2)}`,
    };
  }
  if (channel === "promo") {
    return {
      commissionPercent: 0,
      fixedFee: 0,
      shippingCost: 0,
      ruleNote: "Venda direta sem comissão de plataforma",
    };
  }
  if (channel === "atacado") {
    return {
      commissionPercent: 0,
      fixedFee: 0,
      shippingCost: 0,
      ruleNote: `Venda B2B (${config.atacadoDiscountPercent.toFixed(0)}% OFF sobre Site)`,
    };
  }
  if (channel === "shopee") {
    return {
      commissionPercent: config.shopeeCommissionPercent,
      fixedFee: config.shopeeFixedFee,
      shippingCost: 0,
      ruleNote: `${config.shopeeCommissionPercent.toFixed(1)}% + R$ ${config.shopeeFixedFee.toFixed(2)} taxa fixa`,
    };
  }
  if (channel === "mercadolivre") {
    if (effectivePrice >= 79) {
      return {
        commissionPercent: config.mlCommissionPercent,
        fixedFee: 0,
        shippingCost: config.mlFreeShippingOver79,
        ruleNote: `${config.mlCommissionPercent.toFixed(1)}% + Frete Grátis R$ ${config.mlFreeShippingOver79.toFixed(2)} (≥ R$ 79)`,
      };
    }
    return {
      commissionPercent: config.mlCommissionPercent,
      fixedFee: config.mlFixedFeeUnder79,
      shippingCost: 0,
      ruleNote: `${config.mlCommissionPercent.toFixed(1)}% + R$ ${config.mlFixedFeeUnder79.toFixed(2)} taxa fixa (< R$ 79)`,
    };
  }
  return {
    commissionPercent: config.tiktokCommissionPercent,
    fixedFee: config.tiktokFixedFee,
    shippingCost: 0,
    ruleNote: `${config.tiktokCommissionPercent.toFixed(1)}% + R$ ${config.tiktokFixedFee.toFixed(2)} taxa fixa`,
  };
}

/**
 * Calcula o preço mínimo de empate (lucro líquido = R$ 0) para o canal.
 */
function computeChannelBreakEven(
  channel: PricingChannelKey,
  totalCost: number,
  couponPercent: number,
  adsPercent: number,
  config: PricingTaxConfig,
): number {
  const couponFactor = Math.max(0.05, 1 - couponPercent / 100);
  const taxRate = config.taxPercent / 100;
  const adsRate = adsPercent / 100;

  if (channel === "mercadolivre") {
    const mlRate = config.mlCommissionPercent / 100;
    const denom = Math.max(0.05, 1 - mlRate - taxRate - adsRate);
    const under79Eff = (totalCost + config.mlFixedFeeUnder79) / denom;
    if (under79Eff < 79) {
      return Number((under79Eff / couponFactor).toFixed(2));
    }
    const over79Eff = (totalCost + config.mlFreeShippingOver79) / denom;
    return Number((over79Eff / couponFactor).toFixed(2));
  }

  const rules = resolveChannelFeeRules(channel, 50, config);
  const denom = Math.max(0.05, 1 - rules.commissionPercent / 100 - taxRate - adsRate);
  const effBreakEven = (totalCost + rules.fixedFee + rules.shippingCost) / denom;
  return Number((effBreakEven / couponFactor).toFixed(2));
}

/**
 * Realiza o raio-X financeiro completo de um preço informado em um canal específico.
 *
 * @description
 * Decompõe exatamente o valor pago pelo cliente em: custo da mercadoria/embalagem,
 * comissão percentual, taxa fixa, frete suportado pelo vendedor, imposto, verba de Ads
 * e lucro líquido final, calculando ainda o break-even e o desconto máximo seguro.
 *
 * @param {PricingChannelKey} channel - Canal de venda a avaliar
 * @param {number} listingPrice - Preço anunciado (vitrine) em R$
 * @param {PricingSimulationInput} input - Parâmetros de custo, cupons, Ads e taxas
 * @returns {ChannelSimulationResult} Resultado financeiro detalhado do canal
 * @example
 * const res = evaluateChannelPrice("shopee", 49.90, input);
 * @since v3.5.0
 * @category Pricing
 */
export function evaluateChannelPrice(
  channel: PricingChannelKey,
  listingPrice: number,
  input: PricingSimulationInput,
): ChannelSimulationResult {
  const safePrice = Math.max(0, Number.isFinite(listingPrice) ? listingPrice : 0);
  const totalCost = Math.max(0, input.productCost) + Math.max(0, input.extraPackagingCost);
  const applyCoupon = channel !== "atacado";
  const effectiveCoupon = applyCoupon ? Math.min(80, Math.max(0, input.couponPercent)) : 0;
  const effectiveAds = channel === "atacado" || channel === "promo" ? 0 : Math.max(0, input.adsPercent);

  const effectivePrice = safePrice * (1 - effectiveCoupon / 100);
  const rules = resolveChannelFeeRules(channel, effectivePrice, input.config);

  const commissionAmount = effectivePrice * (rules.commissionPercent / 100);
  const taxAmount = effectivePrice * (input.config.taxPercent / 100);
  const adsAmount = effectivePrice * (effectiveAds / 100);
  const totalDeductions =
    commissionAmount + rules.fixedFee + rules.shippingCost + taxAmount + adsAmount;

  const netProfit = effectivePrice - totalCost - totalDeductions;
  const netMarginPercent = effectivePrice > 0 ? (netProfit / effectivePrice) * 100 : 0;
  const markupMultiplier = totalCost > 0 ? effectivePrice / totalCost : 0;

  const breakEvenPrice = computeChannelBreakEven(
    channel,
    totalCost,
    effectiveCoupon,
    effectiveAds,
    input.config,
  );
  const maxSafeDiscountPercent =
    safePrice > 0 && safePrice > breakEvenPrice
      ? Math.max(0, ((safePrice - breakEvenPrice) / safePrice) * 100)
      : 0;

  const meta = CHANNEL_METADATA[channel];
  return {
    channel,
    label: meta.label,
    group: meta.group,
    suggestedPrice: Number(safePrice.toFixed(2)),
    effectivePrice: Number(effectivePrice.toFixed(2)),
    totalCost: Number(totalCost.toFixed(2)),
    commissionAmount: Number(commissionAmount.toFixed(2)),
    commissionPercent: rules.commissionPercent,
    fixedFeeAmount: Number(rules.fixedFee.toFixed(2)),
    shippingCost: Number(rules.shippingCost.toFixed(2)),
    taxAmount: Number(taxAmount.toFixed(2)),
    adsAmount: Number(adsAmount.toFixed(2)),
    totalDeductions: Number(totalDeductions.toFixed(2)),
    netProfit: Number(netProfit.toFixed(2)),
    netMarginPercent: Number(netMarginPercent.toFixed(1)),
    markupMultiplier: Number(markupMultiplier.toFixed(2)),
    breakEvenPrice,
    maxSafeDiscountPercent: Number(maxSafeDiscountPercent.toFixed(1)),
    health: classifyMarginHealth(netMarginPercent),
    ruleNote: rules.ruleNote,
  };
}

/**
 * Calcula o preço sugerido ideal para um canal atingir a meta de margem (%) ou lucro (R$).
 *
 * @param {PricingChannelKey} channel - Canal alvo
 * @param {PricingSimulationInput} input - Parâmetros da simulação
 * @param {number} [siteReferencePrice] - Preço do Site (usado como base para Atacado quando aplicável)
 * @returns {number} Preço sugerido já arredondado segundo `input.roundingMode`
 * @since v3.5.0
 * @category Pricing
 */
export function calculateSuggestedPriceForChannel(
  channel: PricingChannelKey,
  input: PricingSimulationInput,
  siteReferencePrice?: number,
): number {
  const totalCost = Math.max(0, input.productCost) + Math.max(0, input.extraPackagingCost);
  if (totalCost <= 0) return 0;

  if (channel === "promo" && siteReferencePrice && siteReferencePrice > 0) {
    const vipRaw = siteReferencePrice * (1 - input.config.vipDiscountPercent / 100);
    return applyCommercialRounding(vipRaw, input.roundingMode);
  }

  if (channel === "atacado" && siteReferencePrice && siteReferencePrice > 0) {
    const wholesaleRaw = siteReferencePrice * (1 - input.config.atacadoDiscountPercent / 100);
    return applyCommercialRounding(wholesaleRaw, input.roundingMode);
  }

  const isMarketplace = CHANNEL_METADATA[channel].group === "marketplace";
  const targetMargin = isMarketplace
    ? input.targetMarketplaceMarginPercent
    : input.targetSiteMarginPercent;
  const applyCoupon = channel !== "atacado";
  const couponFactor = applyCoupon ? Math.max(0.1, 1 - input.couponPercent / 100) : 1;
  const effectiveAds = channel === "atacado" || channel === "promo" ? 0 : Math.max(0, input.adsPercent);
  const taxRate = input.config.taxPercent / 100;
  const adsRate = effectiveAds / 100;

  const solveRaw = (commissionPct: number, fixedFee: number, shipping: number): number => {
    const commRate = commissionPct / 100;
    if (input.goalMode === "profit") {
      const denom = Math.max(0.08, 1 - commRate - taxRate - adsRate);
      const eff = (totalCost + fixedFee + shipping + Math.max(0, input.targetProfitBrl)) / denom;
      return eff / couponFactor;
    }
    const marginRate = Math.min(0.85, Math.max(0, targetMargin / 100));
    const denom = Math.max(0.08, 1 - commRate - taxRate - adsRate - marginRate);
    const eff = (totalCost + fixedFee + shipping) / denom;
    return eff / couponFactor;
  };

  if (channel === "mercadolivre") {
    const under79Raw = solveRaw(input.config.mlCommissionPercent, input.config.mlFixedFeeUnder79, 0);
    const under79Rounded = applyCommercialRounding(under79Raw, input.roundingMode);
    if (under79Rounded * couponFactor < 79) {
      return under79Rounded;
    }
    const over79Raw = solveRaw(
      input.config.mlCommissionPercent,
      0,
      input.config.mlFreeShippingOver79,
    );
    return applyCommercialRounding(Math.max(79, over79Raw), input.roundingMode);
  }

  const rules = resolveChannelFeeRules(channel, 50, input.config);
  const raw = solveRaw(rules.commissionPercent, rules.fixedFee, rules.shippingCost);
  return applyCommercialRounding(raw, input.roundingMode);
}

/**
 * Detecta se um preço no Mercado Livre caiu na armadilha do degrau de R$ 79,00,
 * comparando o lucro real com a alternativa de precificar a R$ 78,90.
 *
 * @param {number} mlListingPrice - Preço anunciado no Mercado Livre
 * @param {PricingSimulationInput} input - Parâmetros da simulação
 * @returns {MlThresholdTrapAlert | null} Alerta detalhado quando baixar para R$ 78,90 aumenta o lucro
 * @since v3.5.0
 * @category Pricing
 */
export function detectMlThresholdTrap(
  mlListingPrice: number,
  input: PricingSimulationInput,
): MlThresholdTrapAlert | null {
  const current = evaluateChannelPrice("mercadolivre", mlListingPrice, input);
  if (current.effectivePrice < 79 || current.effectivePrice > 135) {
    return null;
  }

  const alternativePrice = 78.9;
  const alternative = evaluateChannelPrice("mercadolivre", alternativePrice, input);
  const profitGain = Number((alternative.netProfit - current.netProfit).toFixed(2));

  if (profitGain <= 0.5) {
    return null;
  }

  return {
    triggered: true,
    currentPrice: current.suggestedPrice,
    currentNetProfit: current.netProfit,
    currentMarginPercent: current.netMarginPercent,
    alternativePrice,
    alternativeNetProfit: alternative.netProfit,
    alternativeMarginPercent: alternative.netMarginPercent,
    profitGainIfLowered: profitGain,
  };
}

/**
 * Executa a simulação completa omnichannel (todos os 6 canais + Preço Único Unificado de Marketplace).
 *
 * @param {PricingSimulationInput} input - Configuração e metas da simulação
 * @param {Partial<Record<PricingChannelKey, number>>} [customPrices] - Preços manuais opcionais (Modo Raio-X Reverso)
 * @returns Resultado consolidado por canal e resumo unificado de marketplace
 * @example
 * const sim = runOmnichannelSimulation(input);
 * @since v3.5.0
 * @category Pricing
 */
export function runOmnichannelSimulation(
  input: PricingSimulationInput,
  customPrices?: Partial<Record<PricingChannelKey, number>>,
): {
  channels: ChannelSimulationResult[];
  unifiedMarketplace: UnifiedMarketplaceSummary;
  mlTrapAlert: MlThresholdTrapAlert | null;
} {
  const sitePrice =
    customPrices?.site != null
      ? customPrices.site
      : calculateSuggestedPriceForChannel("site", input);

  const orderedChannels: PricingChannelKey[] = [
    "site",
    "promo",
    "atacado",
    "shopee",
    "mercadolivre",
    "tiktok",
  ];

  const channels = orderedChannels.map((ch) => {
    const manual = customPrices?.[ch];
    const price =
      manual != null
        ? manual
        : ch === "site"
        ? sitePrice
        : calculateSuggestedPriceForChannel(ch, input, sitePrice);
    return evaluateChannelPrice(ch, price, input);
  });

  const marketplaceResults = channels.filter((c) => c.group === "marketplace");
  const limiting = [...marketplaceResults].sort((a, b) => b.suggestedPrice - a.suggestedPrice)[0];
  const unifiedPrice = limiting ? limiting.suggestedPrice : 0;

  const unifiedBreakdown = (["shopee", "mercadolivre", "tiktok"] as PricingChannelKey[]).map((ch) =>
    evaluateChannelPrice(ch, unifiedPrice, input),
  );

  const mlResult = channels.find((c) => c.channel === "mercadolivre");
  const mlTrapAlert = mlResult ? detectMlThresholdTrap(mlResult.suggestedPrice, input) : null;
  const unifiedTrapAlert = detectMlThresholdTrap(unifiedPrice, input);

  return {
    channels,
    unifiedMarketplace: {
      unifiedPrice,
      limitingChannelLabel: limiting?.label || "Mercado Livre",
      results: unifiedBreakdown,
      mlTrapAlert: unifiedTrapAlert,
    },
    mlTrapAlert,
  };
}
