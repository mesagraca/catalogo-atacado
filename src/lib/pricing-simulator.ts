/**
 * Motor matemático puro de simulação e formação de preços omnichannel para a Mesa & Graça.
 *
 * @description
 * Calcula preços ideais por meta de margem (%) ou lucro líquido (R$), realiza raio-X
 * reverso de preços definidos pelo usuário, aplica automaticamente as tabelas oficiais
 * escalonadas de 2026 (Shopee CNPJ 4 faixas, Mercado Livre Clássico/Premium + envio
 * escalonado e TikTok Shop com/sem SFP), detecta armadilhas de degrau (ML R$ 79 e
 * Shopee R$ 80 / R$ 100) e propõe o Preço Único Unificado para todos os marketplaces.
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
export type MlListingType = "premium" | "classic";
export type TrayPlanKey = "lancamento" | "crescimento" | "avancado" | "enterprise";
export type SitePaymentProfile =
  | "vindi_card_30d"
  | "vindi_card_14d"
  | "vindi_pix"
  | "vindi_boleto"
  | "tray_manual"
  | "vindi_mix"
  | "vindi_card"
  | "external_gateway";

export interface TrayPlanFeeProfile {
  key: TrayPlanKey;
  label: string;
  /** Mensalidade no ciclo mensal (R$) */
  monthlyEstimateBrl: number;
  /** Mensalidade equivalente no ciclo anual (R$) */
  monthlyAnnualPlanBrl: number;
  /** Taxa percentual cobrada pela Tray sobre vendas integradas via Hub nos marketplaces (%) */
  marketplaceHubPercent: number;
  /** Taxa percentual cobrada pela Tray no Site ao usar outros intermediadores fora do Tray Pagamentos (%) */
  externalGatewayPercent: number;
  /** Taxa percentual cobrada pela Tray em PDV e inclusão de pedido manual (%, teto R$ 599/mês) */
  manualOrderPercent: number;
  /** Tarifa de cartão de crédito no Tray Pagamentos — recebimento em 30 dias (%) */
  card30dPercent: number;
  /** Tarifa de cartão de crédito no Tray Pagamentos — recebimento em 14 dias (%) */
  card14dPercent: number;
  /** Tarifa fixa por transação de cartão no Tray Pagamentos (R$) */
  cardFixedFee: number;
  /** Tarifa fixa de boleto bancário no Tray Pagamentos — recebimento em 2 dias (R$) */
  boletoFixedFee: number;
  /** Tarifa percentual de Pix no Tray Pagamentos — recebimento em até 24h (%) */
  pixPercent: number;
  /** Piso mínimo de Pix no Tray Pagamentos (R$) */
  pixMinFee: number;
}

export interface PricingTaxConfig {
  /** Imposto sobre faturamento (ex: Simples Nacional %) */
  taxPercent: number;
  /** Taxa de gateway / cartão na Loja Virtual (%) */
  siteGatewayPercent: number;
  /** Taxa fixa por transação na Loja Virtual (R$) */
  siteFixedFee: number;
  /** Frete subsidiado pela loja na Loja Virtual (R$) */
  siteSubsidizedShipping: number;
  /** Comissão base da Shopee na 1ª faixa até R$ 79,99 ou modo manual (%) */
  shopeeCommissionPercent: number;
  /** Taxa fixa base da Shopee na 1ª faixa até R$ 79,99 ou modo manual (R$) */
  shopeeFixedFee: number;
  /** Comissão base do Mercado Livre em modo manual (%) */
  mlCommissionPercent: number;
  /** Custo operacional/envio do Mercado Livre abaixo de R$ 79 em modo manual (R$) */
  mlFixedFeeUnder79: number;
  /** Custo médio de frete grátis obrigatório no Mercado Livre >= R$ 79 em modo manual (R$) */
  mlFreeShippingOver79: number;
  /** Comissão base do TikTok Shop em modo manual (%) */
  tiktokCommissionPercent: number;
  /** Taxa fixa base do TikTok Shop em modo manual (R$) */
  tiktokFixedFee: number;
  /** Desconto padrão do Grupo VIP sobre o preço do Site (%) */
  vipDiscountPercent: number;
  /** Desconto padrão do Atacado sobre o preço do Site (%) */
  atacadoDiscountPercent: number;
  /** Quando true (padrão), aplica automaticamente as faixas oficiais 2026 de Shopee, ML e TikTok */
  useTieredMarketplaceRules?: boolean;
  /** Tipo de anúncio no Mercado Livre: "premium" (16,5%/13,5%) ou "classic" (11,5%/10,5%) */
  mlListingType?: MlListingType;
  /** Indica se a loja participa do Programa de Frete (SFP +6%, teto R$ 50) no TikTok Shop */
  tiktokSfpEnabled?: boolean;
  /** Plano contratado na Tray Commerce (define taxa de Hub em marketplaces e gateway externo) */
  trayPlan?: TrayPlanKey;
  /** Quando true (padrão), soma a taxa de Hub da Tray (0%–1,25%) nos marketplaces integrados */
  includeTrayHubFee?: boolean;
  /** Perfil de recebimento no Site próprio (Tray Pagamentos by Vindi ou Gateway Externo) */
  sitePaymentProfile?: SitePaymentProfile;
}

export interface ChannelFeeRuleResolution {
  commissionPercent: number;
  fixedFee: number;
  shippingCost: number;
  ruleNote: string;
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

export interface ShopeeThresholdTrapAlert {
  triggered: boolean;
  thresholdLabel: string;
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
  shopeeTrapAlert: ShopeeThresholdTrapAlert | null;
}

export const DEFAULT_PRICING_TAX_CONFIG: PricingTaxConfig = {
  taxPercent: 5.0,
  siteGatewayPercent: 4.39,
  siteFixedFee: 0.39,
  siteSubsidizedShipping: 0,
  shopeeCommissionPercent: 20.0,
  shopeeFixedFee: 4.5,
  mlCommissionPercent: 16.5,
  mlFixedFeeUnder79: 9.43,
  mlFreeShippingOver79: 21.78,
  tiktokCommissionPercent: 12.0,
  tiktokFixedFee: 6.0,
  vipDiscountPercent: 10.0,
  atacadoDiscountPercent: 15.0,
  useTieredMarketplaceRules: true,
  mlListingType: "premium",
  tiktokSfpEnabled: true,
  trayPlan: "lancamento",
  includeTrayHubFee: true,
  sitePaymentProfile: "vindi_card_30d",
};

const TRAY_PLAN_CATALOG: Record<TrayPlanKey, TrayPlanFeeProfile> = {
  lancamento: {
    key: "lancamento",
    label: "Lançamento (Start)",
    monthlyEstimateBrl: 59,
    monthlyAnnualPlanBrl: 39,
    marketplaceHubPercent: 1.25,
    externalGatewayPercent: 1.25,
    manualOrderPercent: 1.25,
    card30dPercent: 4.39,
    card14dPercent: 4.89,
    cardFixedFee: 0.39,
    boletoFixedFee: 2.99,
    pixPercent: 0.95,
    pixMinFee: 1.6,
  },
  crescimento: {
    key: "crescimento",
    label: "Crescimento",
    monthlyEstimateBrl: 159,
    monthlyAnnualPlanBrl: 129,
    marketplaceHubPercent: 1.0,
    externalGatewayPercent: 1.0,
    manualOrderPercent: 1.0,
    card30dPercent: 3.59,
    card14dPercent: 3.99,
    cardFixedFee: 0.39,
    boletoFixedFee: 2.99,
    pixPercent: 0.95,
    pixMinFee: 1.6,
  },
  avancado: {
    key: "avancado",
    label: "Avançado",
    monthlyEstimateBrl: 449,
    monthlyAnnualPlanBrl: 359,
    marketplaceHubPercent: 0.75,
    externalGatewayPercent: 0.75,
    manualOrderPercent: 0.75,
    card30dPercent: 3.19,
    card14dPercent: 3.49,
    cardFixedFee: 0.39,
    boletoFixedFee: 2.99,
    pixPercent: 0.95,
    pixMinFee: 1.6,
  },
  enterprise: {
    key: "enterprise",
    label: "Ultra (Sob consulta)",
    monthlyEstimateBrl: 1399,
    monthlyAnnualPlanBrl: 1399,
    marketplaceHubPercent: 0,
    externalGatewayPercent: 0,
    manualOrderPercent: 0,
    card30dPercent: 3.19,
    card14dPercent: 3.49,
    cardFixedFee: 0.39,
    boletoFixedFee: 2.99,
    pixPercent: 0.95,
    pixMinFee: 1.6,
  },
};

/**
 * Retorna a tabela oficial de tarifas da Tray Commerce (tray.com.br/planos-precos) para o plano selecionado.
 *
 * @description
 * Permite simular tanto o plano atual quanto futuras migrações conforme a loja cresce:
 * - Lançamento (Start): Hub 1,25% | Cartão 30d 4,39% + R$ 0,39 | Cartão 14d 4,89% + R$ 0,39 | Pix 0,95% (mín. R$ 1,60) | Boleto R$ 2,99
 * - Crescimento: Hub 1,00% | Cartão 30d 3,59% + R$ 0,39 | Cartão 14d 3,99% + R$ 0,39 | Pix 0,95% (mín. R$ 1,60) | Boleto R$ 2,99
 * - Avançado: Hub 0,75% | Cartão 30d 3,19% + R$ 0,39 | Cartão 14d 3,49% + R$ 0,39 | Pix 0,95% (mín. R$ 1,60) | Boleto R$ 2,99
 * - Ultra: Sob consulta (base negociável)
 *
 * @param {TrayPlanKey} [plan="lancamento"] - Chave do plano Tray contratado
 * @returns {TrayPlanFeeProfile} Perfil tarifário oficial do plano
 * @example
 * resolveTrayPlanFees("lancamento") // { marketplaceHubPercent: 1.25, card30dPercent: 4.39, ... }
 * @since v4.7.0
 * @category Pricing
 */
export function resolveTrayPlanFees(plan: TrayPlanKey = "lancamento"): TrayPlanFeeProfile {
  return TRAY_PLAN_CATALOG[plan] ?? TRAY_PLAN_CATALOG.lancamento;
}

/**
 * Resolve as tarifas oficiais de pagamento e plataforma do Site próprio (Tray Commerce + Tray Pagamentos).
 *
 * @description
 * Vincula automaticamente as tarifas oficiais ao plano Tray selecionado (`tray.com.br/planos-precos`):
 * - `vindi_card_30d` (e alias legado `vindi_card`): Cartão 30 dias do plano (4,39% / 3,59% / 3,19% + R$ 0,39)
 * - `vindi_card_14d`: Cartão 14 dias do plano (4,89% / 3,99% / 3,49% + R$ 0,39)
 * - `vindi_pix`: Pix 0,95% com piso mínimo de R$ 1,60 por pedido (recebimento em até 24h)
 * - `vindi_boleto`: Boleto bancário R$ 2,99 fixo por pedido (recebimento em 2 dias)
 * - `vindi_mix`: usa `siteGatewayPercent` + `siteFixedFee` editáveis manualmente
 * - `external_gateway`: soma ao gateway a tarifa de outros intermediadores do plano Tray (1,25% / 1,00% / 0,75%)
 *
 * @param {number} effectivePrice - Preço efetivo do pedido no Site (R$)
 * @param {PricingTaxConfig} config - Configuração fiscal e de plano Tray
 * @returns {ChannelFeeRuleResolution} Comissão percentual, taxa fixa, frete subsidiado e legenda
 * @example
 * resolveSite2026Fee(100, { ...DEFAULT_PRICING_TAX_CONFIG, trayPlan: "lancamento", sitePaymentProfile: "vindi_card_30d" })
 * @since v4.7.0
 * @category Pricing
 */
export function resolveSite2026Fee(
  effectivePrice: number,
  config: PricingTaxConfig,
): ChannelFeeRuleResolution {
  const profile = config.sitePaymentProfile ?? "vindi_card_30d";
  const plan = resolveTrayPlanFees(config.trayPlan ?? "lancamento");

  if (profile === "vindi_pix") {
    const pixPctAmount = effectivePrice * (plan.pixPercent / 100);
    if (effectivePrice > 0 && pixPctAmount < plan.pixMinFee) {
      return {
        commissionPercent: 0,
        fixedFee: plan.pixMinFee,
        shippingCost: config.siteSubsidizedShipping,
        ruleNote: `Tray ${plan.label} + Pix (piso mín. R$ ${plan.pixMinFee.toFixed(2).replace(".", ",")})`,
      };
    }
    return {
      commissionPercent: plan.pixPercent,
      fixedFee: 0,
      shippingCost: config.siteSubsidizedShipping,
      ruleNote: `Tray ${plan.label} + Pix ${plan.pixPercent.toFixed(2).replace(".", ",")}%`,
    };
  }

  if (profile === "vindi_boleto") {
    return {
      commissionPercent: 0,
      fixedFee: plan.boletoFixedFee,
      shippingCost: config.siteSubsidizedShipping,
      ruleNote: `Tray ${plan.label} + Boleto R$ ${plan.boletoFixedFee.toFixed(2).replace(".", ",")} (2 dias)`,
    };
  }

  if (profile === "tray_manual") {
    return {
      commissionPercent: plan.manualOrderPercent,
      fixedFee: 0,
      shippingCost: config.siteSubsidizedShipping,
      ruleNote: `Tray ${plan.label} — PDV / Pedido Manual (${plan.manualOrderPercent.toFixed(2).replace(".", ",")}%)`,
    };
  }

  if (profile === "vindi_card_30d" || profile === "vindi_card") {
    return {
      commissionPercent: plan.card30dPercent,
      fixedFee: plan.cardFixedFee,
      shippingCost: config.siteSubsidizedShipping,
      ruleNote: `Tray ${plan.label} + Cartão 30d ${plan.card30dPercent.toFixed(2).replace(".", ",")}% + R$ ${plan.cardFixedFee.toFixed(2).replace(".", ",")}`,
    };
  }

  if (profile === "vindi_card_14d") {
    return {
      commissionPercent: plan.card14dPercent,
      fixedFee: plan.cardFixedFee,
      shippingCost: config.siteSubsidizedShipping,
      ruleNote: `Tray ${plan.label} + Cartão 14d ${plan.card14dPercent.toFixed(2).replace(".", ",")}% + R$ ${plan.cardFixedFee.toFixed(2).replace(".", ",")}`,
    };
  }

  if (profile === "external_gateway") {
    const totalPct = Number((config.siteGatewayPercent + plan.externalGatewayPercent).toFixed(2));
    return {
      commissionPercent: totalPct,
      fixedFee: config.siteFixedFee,
      shippingCost: config.siteSubsidizedShipping,
      ruleNote: `Gateway ${config.siteGatewayPercent.toFixed(2).replace(".", ",")}% + Tray ${plan.label} ${plan.externalGatewayPercent.toFixed(2).replace(".", ",")}% + R$ ${config.siteFixedFee.toFixed(2).replace(".", ",")}`,
    };
  }

  return {
    commissionPercent: config.siteGatewayPercent,
    fixedFee: config.siteFixedFee,
    shippingCost: config.siteSubsidizedShipping,
    ruleNote: `Tray ${plan.label} + Mix Manual ${config.siteGatewayPercent.toFixed(2).replace(".", ",")}% + R$ ${config.siteFixedFee.toFixed(2).replace(".", ",")}`,
  };
}

/**
 * Mapeia a forma de pagamento real retornada pela API da Tray Commerce para o perfil tarifário oficial.
 *
 * @description
 * Converte `payment_method` e `payment_method_type` de um pedido da Loja Virtual ou Grupo VIP
 * na regra exata publicada em `tray.com.br/planos-precos`:
 * - Pix (`pix` / `"Pix - Vindi"`): `vindi_pix` (0,95% com piso mínimo de R$ 1,60)
 * - Boleto (`bank_billet` / `"Boleto"`): `vindi_boleto` (R$ 2,99 fixo)
 * - Cartão (`credit_card` / `"Cartão ... - Vindi"`): `vindi_card_30d` (4,39% / 3,59% / 3,19% + R$ 0,39)
 * - Pedido Manual / PDV / Outros fora da Vindi (`Outros`, `Vale postal` ou `PARTICULAR` sem Vindi): `tray_manual` (1,25% / 1,00% / 0,75%)
 *
 * @param {string | null} [paymentMethod] - Descrição textual da forma de pagamento na Tray
 * @param {string | null} [paymentMethodType] - Tipo padronizado da Tray (`pix`, `credit_card`, `bank_billet`)
 * @param {boolean} [isManualChannel=false] - True quando o pedido veio de `PARTICULAR` (Grupo VIP / manual)
 * @returns {SitePaymentProfile} Perfil tarifário oficial aplicável ao pedido
 * @example
 * resolveTrayPaymentProfileFromOrder("Pix - Vindi", "pix") // "vindi_pix"
 * resolveTrayPaymentProfileFromOrder("Cartão MasterCard - Vindi", "credit_card") // "vindi_card_30d"
 * resolveTrayPaymentProfileFromOrder("Outros", "", true) // "tray_manual"
 * @since v4.9.0
 * @category Pricing
 */
export function resolveTrayPaymentProfileFromOrder(
  paymentMethod?: string | null,
  paymentMethodType?: string | null,
  isManualChannel = false,
): SitePaymentProfile {
  const typeNorm = (paymentMethodType || "").toLowerCase().trim();
  const methodNorm = (paymentMethod || "").toLowerCase().trim();

  if (typeNorm === "pix" || methodNorm.includes("pix")) {
    return "vindi_pix";
  }
  if (
    typeNorm === "bank_billet" ||
    typeNorm === "boleto" ||
    methodNorm.includes("boleto")
  ) {
    return "vindi_boleto";
  }
  if (
    typeNorm === "credit_card" ||
    typeNorm === "debit_card" ||
    methodNorm.includes("cart") ||
    methodNorm.includes("visa") ||
    methodNorm.includes("master") ||
    methodNorm.includes("elo") ||
    methodNorm.includes("amex") ||
    methodNorm.includes("hiper")
  ) {
    return "vindi_card_30d";
  }

  // Pagamentos manuais/offline ou intermediadores externos (sem Vindi)
  if (
    methodNorm.includes("outro") ||
    methodNorm.includes("vale") ||
    methodNorm.includes("dinheiro") ||
    methodNorm.includes("transfer") ||
    methodNorm.includes("dep") ||
    methodNorm.includes("manual") ||
    methodNorm.includes("pdv") ||
    (isManualChannel && !methodNorm && !typeNorm)
  ) {
    return "tray_manual";
  }

  if (methodNorm && !methodNorm.includes("vindi") && !methodNorm.includes("tray")) {
    return "tray_manual";
  }

  return "vindi_card_30d";
}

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
 * Resolve a faixa oficial 2026 de comissão e taxa fixa da Shopee Brasil (CNPJ — Artigo 26839).
 *
 * @description
 * Aplica as faixas escalonadas por preço do item:
 * - `< R$ 9,00`: 20% + taxa fixa equivalente a 50% do preço do produto
 * - `R$ 9,00 a R$ 79,99`: 20% + R$ 4,50
 * - `R$ 80,00 a R$ 99,99`: 14% + R$ 16,00 (com subsídio Pix 5% pago pela Shopee)
 * - `R$ 100,00 a R$ 199,99`: 14% + R$ 20,00 (com subsídio Pix 5% pago pela Shopee)
 * - `≥ R$ 200,00`: 14% + R$ 26,00 (com subsídio Pix 5%–8% pago pela Shopee)
 *
 * @param {number} effectivePrice - Preço unitário efetivo do item/anúncio (R$)
 * @returns {ChannelFeeRuleResolution} Comissão percentual, taxa fixa e descrição da faixa
 * @example
 * resolveShopee2026Fee(129.9) // { commissionPercent: 14, fixedFee: 20, shippingCost: 0, ... }
 * @since v4.6.0
 * @category Pricing
 */
export function resolveShopee2026Fee(effectivePrice: number): ChannelFeeRuleResolution {
  if (effectivePrice > 0 && effectivePrice < 9) {
    const halfFee = Number((effectivePrice * 0.5).toFixed(2));
    return {
      commissionPercent: 20.0,
      fixedFee: halfFee,
      shippingCost: 0,
      ruleNote: `Shopee 2026 (< R$ 9): 20% + 50% fixa (R$ ${halfFee.toFixed(2)})`,
    };
  }
  if (effectivePrice < 80) {
    return {
      commissionPercent: 20.0,
      fixedFee: 4.5,
      shippingCost: 0,
      ruleNote: "Shopee 2026 (até R$ 79,99): 20% + R$ 4,50 fixa",
    };
  }
  if (effectivePrice < 100) {
    return {
      commissionPercent: 14.0,
      fixedFee: 16.0,
      shippingCost: 0,
      ruleNote: "Shopee 2026 (R$ 80–99,99): 14% + R$ 16,00 fixa",
    };
  }
  if (effectivePrice < 200) {
    return {
      commissionPercent: 14.0,
      fixedFee: 20.0,
      shippingCost: 0,
      ruleNote: "Shopee 2026 (R$ 100–199,99): 14% + R$ 20,00 fixa",
    };
  }
  return {
    commissionPercent: 14.0,
    fixedFee: 26.0,
    shippingCost: 0,
    ruleNote: "Shopee 2026 (≥ R$ 200): 14% + R$ 26,00 fixa",
  };
}

/**
 * Resolve a faixa oficial 2026 do Mercado Livre Brasil para a categoria Casa/Mesa Posta (300g–500g).
 *
 * @description
 * Reflete a tabela ao vivo da conta Mesa & Graça (`MLB186057`):
 * - Comissão Premium: 16,5% até R$ 149,99 | 13,5% a partir de R$ 150,00
 * - Comissão Clássico: 11,5% até R$ 149,99 | 10,5% a partir de R$ 150,00
 * - Custo operacional/envio escalonado por faixa de preço (`R$ 6,80` a `R$ 27,90`).
 *
 * @param {number} effectivePrice - Preço unitário efetivo do anúncio (R$)
 * @param {MlListingType} [listingType="premium"] - Modalidade Clássico ou Premium
 * @returns {ChannelFeeRuleResolution} Comissão percentual, custo operacional/frete e descrição
 * @example
 * resolveMercadoLivre2026Fee(159.9, "premium") // 13.5% + R$ 24.54 frete
 * @since v4.6.0
 * @category Pricing
 */
export function resolveMercadoLivre2026Fee(
  effectivePrice: number,
  listingType: MlListingType = "premium",
): ChannelFeeRuleResolution {
  const isClassic = listingType === "classic";
  const label = isClassic ? "Clássico" : "Premium";
  const commPct =
    effectivePrice >= 150 ? (isClassic ? 10.5 : 13.5) : isClassic ? 11.5 : 16.5;

  if (effectivePrice < 19) {
    return {
      commissionPercent: commPct,
      fixedFee: 6.8,
      shippingCost: 0,
      ruleNote: `ML 2026 ${label} (< R$ 19): ${commPct.toFixed(1)}% + R$ 6,80 envio`,
    };
  }
  if (effectivePrice < 49) {
    return {
      commissionPercent: commPct,
      fixedFee: 7.94,
      shippingCost: 0,
      ruleNote: `ML 2026 ${label} (R$ 19–48,99): ${commPct.toFixed(1)}% + R$ 7,94 envio`,
    };
  }
  if (effectivePrice < 79) {
    return {
      commissionPercent: commPct,
      fixedFee: 9.43,
      shippingCost: 0,
      ruleNote: `ML 2026 ${label} (R$ 49–78,99): ${commPct.toFixed(1)}% + R$ 9,43 envio`,
    };
  }
  if (effectivePrice < 100) {
    return {
      commissionPercent: commPct,
      fixedFee: 0,
      shippingCost: 16.62,
      ruleNote: `ML 2026 ${label} (R$ 79–99,99): ${commPct.toFixed(1)}% + R$ 16,62 frete`,
    };
  }
  if (effectivePrice < 120) {
    return {
      commissionPercent: commPct,
      fixedFee: 0,
      shippingCost: 19.38,
      ruleNote: `ML 2026 ${label} (R$ 100–119,99): ${commPct.toFixed(1)}% + R$ 19,38 frete`,
    };
  }
  if (effectivePrice < 150) {
    return {
      commissionPercent: commPct,
      fixedFee: 0,
      shippingCost: 21.78,
      ruleNote: `ML 2026 ${label} (R$ 120–149,99): ${commPct.toFixed(1)}% + R$ 21,78 frete`,
    };
  }
  if (effectivePrice < 200) {
    return {
      commissionPercent: commPct,
      fixedFee: 0,
      shippingCost: 24.54,
      ruleNote: `ML 2026 ${label} (R$ 150–199,99): ${commPct.toFixed(1)}% + R$ 24,54 frete`,
    };
  }
  return {
    commissionPercent: commPct,
    fixedFee: 0,
    shippingCost: 27.9,
    ruleNote: `ML 2026 ${label} (≥ R$ 200): ${commPct.toFixed(1)}% + R$ 27,90 frete`,
  };
}

/**
 * Resolve a faixa oficial 2026 do TikTok Shop Brasil (Casa & Decoração).
 *
 * @description
 * - `< R$ 50,00`: 10% comissão + R$ 4,00 taxa fixa (+ 6% Programa de Frete SFP, teto R$ 50)
 * - `≥ R$ 50,00`: 6% comissão + R$ 6,00 taxa fixa (+ 6% Programa de Frete SFP, teto R$ 50)
 *
 * @param {number} effectivePrice - Preço unitário efetivo do item (R$)
 * @param {boolean} [sfpEnabled=true] - Participação no Programa de Frete (SFP +6%)
 * @returns {ChannelFeeRuleResolution} Comissão percentual, taxa fixa, frete SFP excedente e descrição
 * @example
 * resolveTikTok2026Fee(120, true) // 12% + R$ 6.00
 * @since v4.6.0
 * @category Pricing
 */
export function resolveTikTok2026Fee(
  effectivePrice: number,
  sfpEnabled = true,
): ChannelFeeRuleResolution {
  const isUnder50 = effectivePrice < 50;
  const baseComm = isUnder50 ? 10.0 : 6.0;
  const fixedFee = isUnder50 ? 4.0 : 6.0;
  const rangeLabel = isUnder50 ? "< R$ 50" : "≥ R$ 50";

  if (!sfpEnabled) {
    return {
      commissionPercent: baseComm,
      fixedFee,
      shippingCost: 0,
      ruleNote: `TikTok 2026 (${rangeLabel}, sem SFP): ${baseComm.toFixed(0)}% + R$ ${fixedFee.toFixed(2)}`,
    };
  }

  // SFP cobra 6% com teto de R$ 50 por item (teto atingido acima de R$ 833,33)
  const sfpRaw = effectivePrice * 0.06;
  if (sfpRaw > 50) {
    return {
      commissionPercent: baseComm,
      fixedFee,
      shippingCost: 50.0,
      ruleNote: `TikTok 2026 (${rangeLabel}): ${baseComm.toFixed(0)}% + R$ ${fixedFee.toFixed(2)} + SFP teto R$ 50`,
    };
  }

  const totalPct = baseComm + 6.0;
  return {
    commissionPercent: totalPct,
    fixedFee,
    shippingCost: 0,
    ruleNote: `TikTok 2026 (${rangeLabel}, c/ SFP): ${totalPct.toFixed(0)}% (${baseComm.toFixed(0)}%+6%) + R$ ${fixedFee.toFixed(2)}`,
  };
}

/**
 * Retorna as alíquotas e taxas fixas aplicáveis a um canal para um preço efetivo.
 *
 * @param {PricingChannelKey} channel - Canal de venda
 * @param {number} effectivePrice - Preço efetivo após desconto comercial (R$)
 * @param {PricingTaxConfig} config - Configuração fiscal e de tarifas
 * @returns {ChannelFeeRuleResolution} Regras aplicadas ao preço informado
 * @example
 * resolveChannelFeeRules("shopee", 129.9, DEFAULT_PRICING_TAX_CONFIG)
 * @since v4.6.0
 * @category Pricing
 */
export function resolveChannelFeeRules(
  channel: PricingChannelKey,
  effectivePrice: number,
  config: PricingTaxConfig,
): ChannelFeeRuleResolution {
  const useTiered = config.useTieredMarketplaceRules !== false;

  if (channel === "site" || channel === "promo") {
    if (useTiered) {
      return resolveSite2026Fee(effectivePrice, config);
    }
    return {
      commissionPercent: config.siteGatewayPercent,
      fixedFee: config.siteFixedFee,
      shippingCost: config.siteSubsidizedShipping,
      ruleNote: `Gateway ${config.siteGatewayPercent.toFixed(1)}% + R$ ${config.siteFixedFee.toFixed(2)}`,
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

  const withTrayHub = (base: ChannelFeeRuleResolution): ChannelFeeRuleResolution => {
    if (!useTiered || config.includeTrayHubFee === false) return base;
    const plan = resolveTrayPlanFees(config.trayPlan ?? "lancamento");
    if (plan.marketplaceHubPercent <= 0) return base;
    return {
      ...base,
      commissionPercent: Number((base.commissionPercent + plan.marketplaceHubPercent).toFixed(2)),
      ruleNote: `${base.ruleNote} + Tray ${plan.label} ${plan.marketplaceHubPercent.toFixed(2)}%`,
    };
  };

  if (channel === "shopee") {
    if (useTiered) {
      return withTrayHub(resolveShopee2026Fee(effectivePrice));
    }
    return {
      commissionPercent: config.shopeeCommissionPercent,
      fixedFee: config.shopeeFixedFee,
      shippingCost: 0,
      ruleNote: `${config.shopeeCommissionPercent.toFixed(1)}% + R$ ${config.shopeeFixedFee.toFixed(2)} taxa fixa`,
    };
  }

  if (channel === "mercadolivre") {
    if (useTiered) {
      return withTrayHub(resolveMercadoLivre2026Fee(effectivePrice, config.mlListingType ?? "premium"));
    }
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

  if (useTiered) {
    return withTrayHub(resolveTikTok2026Fee(effectivePrice, config.tiktokSfpEnabled !== false));
  }
  return {
    commissionPercent: config.tiktokCommissionPercent,
    fixedFee: config.tiktokFixedFee,
    shippingCost: 0,
    ruleNote: `${config.tiktokCommissionPercent.toFixed(1)}% + R$ ${config.tiktokFixedFee.toFixed(2)} taxa fixa`,
  };
}

/**
 * Retorna os pontos mínimos e representativos de cada faixa de preço do canal para o solver exato.
 */
function getChannelTierBands(
  channel: PricingChannelKey,
  config: PricingTaxConfig,
): Array<{ minEff: number; maxEff: number; probeEff: number }> {
  const useTiered = config.useTieredMarketplaceRules !== false;
  if (!useTiered) {
    if (channel === "mercadolivre") {
      return [
        { minEff: 0.01, maxEff: 78.99, probeEff: 50 },
        { minEff: 79, maxEff: Infinity, probeEff: 120 },
      ];
    }
    return [{ minEff: 0.01, maxEff: Infinity, probeEff: 50 }];
  }

  if (channel === "shopee") {
    return [
      { minEff: 9, maxEff: 79.99, probeEff: 50 },
      { minEff: 80, maxEff: 99.99, probeEff: 90 },
      { minEff: 100, maxEff: 199.99, probeEff: 140 },
      { minEff: 200, maxEff: Infinity, probeEff: 250 },
    ];
  }
  if (channel === "mercadolivre") {
    return [
      { minEff: 0.01, maxEff: 18.99, probeEff: 15 },
      { minEff: 19, maxEff: 48.99, probeEff: 35 },
      { minEff: 49, maxEff: 78.99, probeEff: 65 },
      { minEff: 79, maxEff: 99.99, probeEff: 89 },
      { minEff: 100, maxEff: 119.99, probeEff: 110 },
      { minEff: 120, maxEff: 149.99, probeEff: 135 },
      { minEff: 150, maxEff: 199.99, probeEff: 170 },
      { minEff: 200, maxEff: Infinity, probeEff: 240 },
    ];
  }
  if (channel === "tiktok") {
    return [
      { minEff: 0.01, maxEff: 49.99, probeEff: 35 },
      { minEff: 50, maxEff: 833.33, probeEff: 120 },
      { minEff: 833.34, maxEff: Infinity, probeEff: 900 },
    ];
  }
  if ((channel === "site" || channel === "promo") && (config.sitePaymentProfile ?? "vindi_card_30d") === "vindi_pix") {
    return [
      { minEff: 0.01, maxEff: 168.42, probeEff: 80 },
      { minEff: 168.43, maxEff: Infinity, probeEff: 250 },
    ];
  }
  return [{ minEff: 0.01, maxEff: Infinity, probeEff: 50 }];
}

/**
 * Calcula o preço mínimo de empate (lucro líquido = R$ 0) considerando todas as faixas do canal.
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
  const bands = getChannelTierBands(channel, config);

  let bestBreakEven = Infinity;
  for (const band of bands) {
    const rules = resolveChannelFeeRules(channel, band.probeEff, config);
    const denom = Math.max(0.05, 1 - rules.commissionPercent / 100 - taxRate - adsRate);
    const rawEff = (totalCost + rules.fixedFee + rules.shippingCost) / denom;
    const clampedEff = Math.max(band.minEff, rawEff);
    if (clampedEff <= band.maxEff) {
      const checkRules = resolveChannelFeeRules(channel, clampedEff, config);
      const net =
        clampedEff * (1 - checkRules.commissionPercent / 100 - taxRate - adsRate) -
        totalCost -
        checkRules.fixedFee -
        checkRules.shippingCost;
      if (net >= -0.02 && clampedEff < bestBreakEven) {
        bestBreakEven = clampedEff;
      }
    }
  }

  if (!Number.isFinite(bestBreakEven)) {
    const last = bands[bands.length - 1];
    const rules = resolveChannelFeeRules(channel, last.probeEff, config);
    const denom = Math.max(0.05, 1 - rules.commissionPercent / 100 - taxRate - adsRate);
    bestBreakEven = (totalCost + rules.fixedFee + rules.shippingCost) / denom;
  }

  return Number((bestBreakEven / couponFactor).toFixed(2));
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
 * const res = evaluateChannelPrice("shopee", 129.90, input);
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
 * Calcula o preço sugerido ideal para um canal atingir a meta de margem (%) ou lucro (R$),
 * resolvendo automaticamente todas as faixas oficiais de 2026.
 *
 * @param {PricingChannelKey} channel - Canal alvo
 * @param {PricingSimulationInput} input - Parâmetros da simulação
 * @param {number} [siteReferencePrice] - Preço do Site (usado como base para VIP/Atacado)
 * @returns {number} Menor preço comercial válido que atinge a meta na sua faixa real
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

  const meetsGoal = (res: ChannelSimulationResult): boolean =>
    input.goalMode === "profit"
      ? res.netProfit >= input.targetProfitBrl - 0.01
      : res.netMarginPercent >= targetMargin - 0.05;

  const bands = getChannelTierBands(channel, input.config);
  let bestCandidate = Infinity;

  for (const band of bands) {
    const rules = resolveChannelFeeRules(channel, band.probeEff, input.config);
    const raw = solveRaw(rules.commissionPercent, rules.fixedFee, rules.shippingCost);
    const minListing = band.minEff / couponFactor;
    const candidate = applyCommercialRounding(Math.max(minListing, raw), input.roundingMode);
    const evaluated = evaluateChannelPrice(channel, candidate, input);
    if (meetsGoal(evaluated) && candidate < bestCandidate) {
      bestCandidate = candidate;
    }
  }

  if (Number.isFinite(bestCandidate)) {
    return bestCandidate;
  }

  const last = bands[bands.length - 1];
  const lastRules = resolveChannelFeeRules(channel, last.probeEff, input.config);
  return applyCommercialRounding(
    solveRaw(lastRules.commissionPercent, lastRules.fixedFee, lastRules.shippingCost),
    input.roundingMode,
  );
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
 * Detecta se um preço na Shopee 2026 caiu na armadilha dos degraus de R$ 80,00 ou R$ 100,00,
 * onde a taxa fixa salta de R$ 4,50 para R$ 16,00 (ou de R$ 16,00 para R$ 20,00).
 *
 * @param {number} shopeeListingPrice - Preço anunciado na Shopee
 * @param {PricingSimulationInput} input - Parâmetros da simulação
 * @returns {ShopeeThresholdTrapAlert | null} Alerta quando reduzir para R$ 79,90 ou R$ 99,90 aumenta o lucro
 * @since v4.6.0
 * @category Pricing
 */
export function detectShopeeThresholdTrap(
  shopeeListingPrice: number,
  input: PricingSimulationInput,
): ShopeeThresholdTrapAlert | null {
  if (input.config.useTieredMarketplaceRules === false) {
    return null;
  }

  const current = evaluateChannelPrice("shopee", shopeeListingPrice, input);
  const candidates: Array<{ min: number; max: number; alt: number; label: string }> = [
    { min: 80, max: 95, alt: 79.9, label: "R$ 80,00 (fixa salta de R$ 4,50 para R$ 16,00)" },
    { min: 100, max: 112, alt: 99.9, label: "R$ 100,00 (fixa salta de R$ 16,00 para R$ 20,00)" },
  ];

  for (const c of candidates) {
    if (current.effectivePrice >= c.min && current.effectivePrice <= c.max) {
      const alt = evaluateChannelPrice("shopee", c.alt, input);
      const gain = Number((alt.netProfit - current.netProfit).toFixed(2));
      if (gain > 0.5) {
        return {
          triggered: true,
          thresholdLabel: c.label,
          currentPrice: current.suggestedPrice,
          currentNetProfit: current.netProfit,
          currentMarginPercent: current.netMarginPercent,
          alternativePrice: c.alt,
          alternativeNetProfit: alt.netProfit,
          alternativeMarginPercent: alt.netMarginPercent,
          profitGainIfLowered: gain,
        };
      }
    }
  }
  return null;
}

/**
 * Executa a simulação completa omnichannel (todos os 6 canais + Preço Único Unificado de Marketplace).
 *
 * @param {PricingSimulationInput} input - Configuração e metas da simulação
 * @param {Partial<Record<PricingChannelKey, number>>} [customPrices] - Preços manuais opcionais (Modo Raio-X Reverso)
 * @returns Resultado consolidado por canal, resumo unificado de marketplace e alertas de degrau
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
  shopeeTrapAlert: ShopeeThresholdTrapAlert | null;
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
  const shopeeResult = channels.find((c) => c.channel === "shopee");
  const mlTrapAlert = mlResult ? detectMlThresholdTrap(mlResult.suggestedPrice, input) : null;
  const shopeeTrapAlert = shopeeResult
    ? detectShopeeThresholdTrap(shopeeResult.suggestedPrice, input)
    : null;
  const unifiedTrapAlert = detectMlThresholdTrap(unifiedPrice, input);
  const unifiedShopeeTrapAlert = detectShopeeThresholdTrap(unifiedPrice, input);

  return {
    channels,
    unifiedMarketplace: {
      unifiedPrice,
      limitingChannelLabel: limiting?.label || "Mercado Livre",
      results: unifiedBreakdown,
      mlTrapAlert: unifiedTrapAlert,
      shopeeTrapAlert: unifiedShopeeTrapAlert,
    },
    mlTrapAlert,
    shopeeTrapAlert,
  };
}
