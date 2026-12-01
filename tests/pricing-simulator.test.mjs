import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_PRICING_TAX_CONFIG,
  applyCommercialRounding,
  classifyMarginHealth,
  evaluateChannelPrice,
  calculateSuggestedPriceForChannel,
  detectMlThresholdTrap,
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

test("calculateSuggestedPriceForChannel atinge ou supera a margem alvo no Site e Shopee", () => {
  const sitePrice = calculateSuggestedPriceForChannel("site", baseInput);
  const siteEval = evaluateChannelPrice("site", sitePrice, baseInput);
  assert.ok(siteEval.netMarginPercent >= 40, `Esperado >= 40%, veio ${siteEval.netMarginPercent}%`);

  const shopeePrice = calculateSuggestedPriceForChannel("shopee", baseInput);
  const shopeeEval = evaluateChannelPrice("shopee", shopeePrice, baseInput);
  assert.ok(shopeeEval.netMarginPercent >= 30, `Esperado >= 30%, veio ${shopeeEval.netMarginPercent}%`);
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
  const kitInput = {
    ...baseInput,
    productCost: 30,
  };
  const trap = detectMlThresholdTrap(82.9, kitInput);
  assert.ok(trap !== null && trap.triggered, "Deveria disparar alerta da armadilha de R$ 79");
  assert.equal(trap.alternativePrice, 78.9);
  assert.ok(trap.profitGainIfLowered > 10, `Ganho esperado > R$ 10, veio R$ ${trap.profitGainIfLowered}`);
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
