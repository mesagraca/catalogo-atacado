import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_PRICING_TAX_CONFIG,
  applyCommercialRounding,
  classifyMarginHealth,
  resolveShopee2026Fee,
  resolveMercadoLivre2026Fee,
  resolveTikTok2026Fee,
  resolveTrayPlanFees,
  resolveSite2026Fee,
  resolveTrayPaymentProfileFromOrder,
  resolveChannelFeeRules,
  evaluateChannelPrice,
  calculateSuggestedPriceForChannel,
  detectMlThresholdTrap,
  detectShopeeThresholdTrap,
  runOmnichannelSimulation,
} from "../src/lib/pricing-simulator.ts";

const baseInput = {
  productCost: 15.2,
  extraPackagingCost: 0,
  targetSiteMarginPercent: 40,
  targetMarketplaceMarginPercent: 30,
  targetProfitBrl: 20,
  goalMode: "margin",
  couponPercent: 0,
  adsPercent: 0,
  roundingMode: "90",
  config: { ...DEFAULT_PRICING_TAX_CONFIG },
};

test("applyCommercialRounding respeita modos 90, 10 e exact sem reduzir abaixo da meta", () => {
  assert.equal(applyCommercialRounding(32.15, "90"), 32.9);
  assert.equal(applyCommercialRounding(32.91, "90"), 33.9);
  assert.equal(applyCommercialRounding(32.11, "10"), 32.2);
  assert.equal(applyCommercialRounding(32.146, "exact"), 32.15);
});

test("classifyMarginHealth classifica semáforo corretamente (>=30 verde, 20-29.9 amarelo, <20 vermelho)", () => {
  assert.equal(classifyMarginHealth(35), "healthy");
  assert.equal(classifyMarginHealth(30), "healthy");
  assert.equal(classifyMarginHealth(29.9), "warning");
  assert.equal(classifyMarginHealth(20), "warning");
  assert.equal(classifyMarginHealth(19.9), "danger");
  assert.equal(classifyMarginHealth(-5), "danger");
});

test("resolveShopee2026Fee aplica todas as 4 faixas oficiais CNPJ 2026 (+ regra < R$ 9)", () => {
  assert.equal(resolveShopee2026Fee(6).fixedFee, 3.0);
  assert.deepEqual(
    { c: resolveShopee2026Fee(79.99).commissionPercent, f: resolveShopee2026Fee(79.99).fixedFee },
    { c: 20, f: 4.5 },
  );
  assert.deepEqual(
    { c: resolveShopee2026Fee(80).commissionPercent, f: resolveShopee2026Fee(80).fixedFee },
    { c: 14, f: 16 },
  );
  assert.deepEqual(
    { c: resolveShopee2026Fee(120).commissionPercent, f: resolveShopee2026Fee(120).fixedFee },
    { c: 14, f: 20 },
  );
  assert.deepEqual(
    { c: resolveShopee2026Fee(220).commissionPercent, f: resolveShopee2026Fee(220).fixedFee },
    { c: 14, f: 26 },
  );
});

test("resolveMercadoLivre2026Fee reflete faixas reais da conta MESAEGRACA (Premium/Clássico + degrau R$ 150)", () => {
  const p60 = resolveMercadoLivre2026Fee(60, "premium");
  assert.equal(p60.commissionPercent, 16.5);
  assert.equal(p60.fixedFee, 9.43);
  assert.equal(p60.shippingCost, 0);

  const p149 = resolveMercadoLivre2026Fee(149.9, "premium");
  const p150 = resolveMercadoLivre2026Fee(150, "premium");
  assert.equal(p149.commissionPercent, 16.5);
  assert.equal(p149.shippingCost, 21.78);
  assert.equal(p150.commissionPercent, 13.5);
  assert.equal(p150.shippingCost, 24.54);

  // R$ 150 paga menos taxas totais que R$ 149,90 por conta da queda de -3 p.p. na comissão
  const fee149 = 149.9 * (p149.commissionPercent / 100) + p149.shippingCost;
  const fee150 = 150 * (p150.commissionPercent / 100) + p150.shippingCost;
  assert.ok(fee150 < fee149, `Esperado taxa em R$ 150 (${fee150}) < R$ 149,90 (${fee149})`);

  const c200 = resolveMercadoLivre2026Fee(200, "classic");
  assert.equal(c200.commissionPercent, 10.5);
  assert.equal(c200.shippingCost, 27.9);
});

test("resolveTikTok2026Fee aplica faixas < R$ 50 e >= R$ 50 com e sem SFP (+6% teto R$ 50)", () => {
  const u50Sfp = resolveTikTok2026Fee(40, true);
  assert.equal(u50Sfp.commissionPercent, 16);
  assert.equal(u50Sfp.fixedFee, 4);

  const o50Sfp = resolveTikTok2026Fee(120, true);
  assert.equal(o50Sfp.commissionPercent, 12);
  assert.equal(o50Sfp.fixedFee, 6);

  const o50NoSfp = resolveTikTok2026Fee(120, false);
  assert.equal(o50NoSfp.commissionPercent, 6);
  assert.equal(o50NoSfp.fixedFee, 6);

  const capSfp = resolveTikTok2026Fee(1000, true);
  assert.equal(capSfp.commissionPercent, 6);
  assert.equal(capSfp.shippingCost, 50);
});

test("calculateSuggestedPriceForChannel atinge ou supera a margem alvo no Site, Shopee, ML e TikTok", () => {
  for (const ch of ["site", "shopee", "mercadolivre", "tiktok"]) {
    const target = ch === "site" ? 40 : 30;
    const price = calculateSuggestedPriceForChannel(ch, baseInput);
    const ev = evaluateChannelPrice(ch, price, baseInput);
    assert.ok(
      ev.netMarginPercent >= target - 0.05,
      `Canal ${ch}: esperado >= ${target}%, veio ${ev.netMarginPercent}% (preço R$ ${price})`,
    );
  }
});

test("calculateSuggestedPriceForChannel resolve corretamente kits de custo mais alto (faixa >= R$ 100)", () => {
  const kitInput = { ...baseInput, productCost: 48 };
  for (const ch of ["shopee", "mercadolivre", "tiktok"]) {
    const price = calculateSuggestedPriceForChannel(ch, kitInput);
    const ev = evaluateChannelPrice(ch, price, kitInput);
    assert.ok(
      ev.netMarginPercent >= 29.95,
      `Kit ${ch}: esperado >= 30%, veio ${ev.netMarginPercent}% (preço R$ ${price})`,
    );
  }
});

test("calculateSuggestedPriceForChannel em modo lucro fixo (R$) entrega pelo menos o lucro alvo", () => {
  const profitInput = {
    ...baseInput,
    goalMode: "profit",
    targetProfitBrl: 18,
  };
  const mlPrice = calculateSuggestedPriceForChannel("mercadolivre", profitInput);
  const mlEval = evaluateChannelPrice("mercadolivre", mlPrice, profitInput);
  assert.ok(mlEval.netProfit >= 18, `Esperado lucro >= 18, veio ${mlEval.netProfit}`);
});

test("detectMlThresholdTrap detecta armadilha quando preço está logo acima de R$ 79 no ML", () => {
  const kitInput = { ...baseInput, productCost: 30 };
  const trap = detectMlThresholdTrap(82.9, kitInput);
  assert.ok(trap !== null && trap.triggered, "Deveria disparar alerta da armadilha de R$ 79");
  assert.equal(trap.alternativePrice, 78.9);
  assert.ok(trap.profitGainIfLowered > 3, `Ganho esperado > R$ 3, veio R$ ${trap.profitGainIfLowered}`);
});

test("detectShopeeThresholdTrap detecta armadilha quando preço está logo acima de R$ 80 na Shopee 2026", () => {
  const kitInput = { ...baseInput, productCost: 30 };
  const trap = detectShopeeThresholdTrap(82.9, kitInput);
  assert.ok(trap !== null && trap.triggered, "Deveria disparar alerta do degrau de R$ 80 na Shopee");
  assert.equal(trap.alternativePrice, 79.9);
  assert.ok(trap.profitGainIfLowered > 3, `Ganho esperado > R$ 3, veio R$ ${trap.profitGainIfLowered}`);
});

test("resolveTrayPlanFees e resolveSite2026Fee refletem todos os planos oficiais da Tray e perfis do Site", () => {
  const lanc = resolveTrayPlanFees("lancamento");
  const cresc = resolveTrayPlanFees("crescimento");
  const avanc = resolveTrayPlanFees("avancado");
  const ultra = resolveTrayPlanFees("enterprise");

  assert.equal(lanc.marketplaceHubPercent, 1.25);
  assert.equal(lanc.card30dPercent, 4.39);
  assert.equal(lanc.card14dPercent, 4.89);

  assert.equal(cresc.marketplaceHubPercent, 1.0);
  assert.equal(cresc.card30dPercent, 3.59);
  assert.equal(cresc.card14dPercent, 3.99);

  assert.equal(avanc.marketplaceHubPercent, 0.75);
  assert.equal(avanc.card30dPercent, 3.19);
  assert.equal(avanc.card14dPercent, 3.49);

  assert.equal(ultra.marketplaceHubPercent, 0);

  // Padrão da loja: Lançamento (Start) + Cartão 30 dias (4,39% + R$ 0,39)
  const defaultSite = resolveSite2026Fee(100, DEFAULT_PRICING_TAX_CONFIG);
  assert.equal(defaultSite.commissionPercent, 4.39);
  assert.equal(defaultSite.fixedFee, 0.39);

  // Cartão 14 dias e troca dinâmica por plano (Crescimento e Avançado)
  const card14Lanc = resolveSite2026Fee(100, {
    ...DEFAULT_PRICING_TAX_CONFIG,
    trayPlan: "lancamento",
    sitePaymentProfile: "vindi_card_14d",
  });
  assert.equal(card14Lanc.commissionPercent, 4.89);
  assert.equal(card14Lanc.fixedFee, 0.39);

  const card30Cresc = resolveSite2026Fee(100, {
    ...DEFAULT_PRICING_TAX_CONFIG,
    trayPlan: "crescimento",
    sitePaymentProfile: "vindi_card_30d",
  });
  assert.equal(card30Cresc.commissionPercent, 3.59);

  const card30Avanc = resolveSite2026Fee(100, {
    ...DEFAULT_PRICING_TAX_CONFIG,
    trayPlan: "avancado",
    sitePaymentProfile: "vindi_card_30d",
  });
  assert.equal(card30Avanc.commissionPercent, 3.19);

  // Boleto Tray Pagamentos: R$ 2,99 fixo (0%)
  const boleto = resolveSite2026Fee(100, {
    ...DEFAULT_PRICING_TAX_CONFIG,
    sitePaymentProfile: "vindi_boleto",
  });
  assert.equal(boleto.commissionPercent, 0);
  assert.equal(boleto.fixedFee, 2.99);

  // Pix Tray Pagamentos: piso mínimo R$ 1,60 abaixo de R$ 168,42 e 0,95% acima
  const pixLow = resolveSite2026Fee(100, { ...DEFAULT_PRICING_TAX_CONFIG, sitePaymentProfile: "vindi_pix" });
  assert.equal(pixLow.commissionPercent, 0);
  assert.equal(pixLow.fixedFee, 1.6);

  const pixHigh = resolveSite2026Fee(250, { ...DEFAULT_PRICING_TAX_CONFIG, sitePaymentProfile: "vindi_pix" });
  assert.equal(pixHigh.commissionPercent, 0.95);
  assert.equal(pixHigh.fixedFee, 0);

  // Outro intermediador soma taxa do plano Tray (Crescimento +1,00%)
  const ext = resolveSite2026Fee(100, {
    ...DEFAULT_PRICING_TAX_CONFIG,
    siteGatewayPercent: 3.5,
    trayPlan: "crescimento",
    sitePaymentProfile: "external_gateway",
  });
  assert.equal(ext.commissionPercent, 4.5);

  // Taxa Hub Tray soma nos marketplaces conforme plano escolhido (e zera no Ultra)
  const shCresc = resolveChannelFeeRules("shopee", 120, { ...DEFAULT_PRICING_TAX_CONFIG, trayPlan: "crescimento" });
  assert.equal(shCresc.commissionPercent, 15.0);
  const shAvanc = resolveChannelFeeRules("shopee", 120, { ...DEFAULT_PRICING_TAX_CONFIG, trayPlan: "avancado" });
  assert.equal(shAvanc.commissionPercent, 14.75);
  const shEnt = resolveChannelFeeRules("shopee", 120, { ...DEFAULT_PRICING_TAX_CONFIG, trayPlan: "enterprise" });
  assert.equal(shEnt.commissionPercent, 14.0);

  // Grupo VIP ("promo") é faturado na Tray e tem paridade 1:1 com as taxas do Site em todos os perfis
  for (const profile of ["vindi_card_30d", "vindi_card_14d", "vindi_pix", "vindi_boleto", "tray_manual"]) {
    const cfg = { ...DEFAULT_PRICING_TAX_CONFIG, sitePaymentProfile: profile };
    const siteRule = resolveChannelFeeRules("site", 120, cfg);
    const vipRule = resolveChannelFeeRules("promo", 120, cfg);
    assert.deepEqual(vipRule, siteRule, `Paridade Grupo VIP vs Site falhou no perfil ${profile}`);
  }

  // Mapeamento de forma de pagamento real da Tray -> perfil tarifário correto
  assert.equal(resolveTrayPaymentProfileFromOrder("Pix - Vindi", "pix"), "vindi_pix");
  assert.equal(resolveTrayPaymentProfileFromOrder("Cartão MasterCard - Vindi", "credit_card"), "vindi_card_30d");
  assert.equal(resolveTrayPaymentProfileFromOrder("Boleto - Vindi", "bank_billet"), "vindi_boleto");
  assert.equal(resolveTrayPaymentProfileFromOrder("Outros", "", true), "tray_manual");
  assert.equal(resolveTrayPaymentProfileFromOrder("Vale postal", "", true), "tray_manual");
  assert.equal(resolveTrayPaymentProfileFromOrder("", "", true), "tray_manual");

  // PDV / Pedido Manual aplica 1,25% (Lançamento) sem taxa fixa
  const manualRule = resolveSite2026Fee(200, {
    ...DEFAULT_PRICING_TAX_CONFIG,
    trayPlan: "lancamento",
    sitePaymentProfile: "tray_manual",
  });
  assert.equal(manualRule.commissionPercent, 1.25);
  assert.equal(manualRule.fixedFee, 0);
});

test("runOmnichannelSimulation garante preço único de marketplace cobrindo todos os canais", () => {
  const sim = runOmnichannelSimulation(baseInput);
  assert.equal(sim.channels.length, 6);
  assert.equal(sim.unifiedMarketplace.results.length, 3);
  for (const res of sim.unifiedMarketplace.results) {
    assert.ok(
      res.netMarginPercent >= 29.5,
      `Canal ${res.label} abaixo da meta com preço único: ${res.netMarginPercent}%`,
    );
  }
});
