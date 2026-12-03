import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeNearZero,
  resolveCommercialDiscountAmount,
  resolveSellerCommercialDiscountRatio,
} from "../src/lib/order-financials.ts";

test("Shopee (#665): frete grátis e moedas Shopee no campo discount não reduzem o faturamento do produto", () => {
  const partialTotal = 44.8;
  const trayDiscount = 8.4; // R$ 8,39 frete grátis Shopee + R$ 0,01 moedas Shopee
  const ratio = resolveSellerCommercialDiscountRatio("shopee", partialTotal, trayDiscount);

  assert.equal(ratio, 1);
  assert.equal(resolveCommercialDiscountAmount("shopee", trayDiscount), 0);

  const effectiveRevenue = partialTotal * ratio;
  const shopeeFee = effectiveRevenue * 0.2 + 4.5; // 8.96 + 4.50 = 13.46
  const netEstimatedRevenue = effectiveRevenue - shopeeFee; // 31.34
  const factoryCost = 24.62;
  const netProfit = normalizeNearZero(netEstimatedRevenue - factoryCost);

  assert.ok(Math.abs(shopeeFee - 13.46) < 0.001);
  assert.ok(Math.abs(netEstimatedRevenue - 31.34) < 0.001);
  assert.ok(Math.abs(netProfit - 6.72) < 0.001);
});

test("Shopee (#667): cupom subsidiado pela Shopee (voucher_from_shopee) não reduz faturamento do vendedor", () => {
  const partialTotal = 371.6;
  const trayDiscount = 76.04; // R$ 28,73 frete + R$ 47,31 cupom Shopee (voucher_from_seller = 0)
  const ratio = resolveSellerCommercialDiscountRatio("shopee", partialTotal, trayDiscount);

  assert.equal(ratio, 1);
});

test("Mercado Livre (#663): frete grátis gravado em discount não gera dedução duplicada", () => {
  const partialTotal = 258.96;
  const trayDiscount = 49.01; // Etiqueta Mercado Envios já contabilizada em sellerShippingCost
  const ratio = resolveSellerCommercialDiscountRatio("mercadolivre", partialTotal, trayDiscount);

  assert.equal(ratio, 1);
  assert.equal(resolveCommercialDiscountAmount("mercadolivre", trayDiscount), 0);
});

test("Grupo VIP (#661) e Loja Virtual: desconto comercial real reduz proporcionalmente o faturamento", () => {
  const vipRatio = resolveSellerCommercialDiscountRatio("grupo_vip", 330, 120);
  assert.ok(Math.abs(330 * vipRatio - 210) < 0.001);
  assert.equal(resolveCommercialDiscountAmount("grupo_vip", 120), 120);

  const siteRatio = resolveSellerCommercialDiscountRatio("site", 100, 10);
  assert.ok(Math.abs(100 * siteRatio - 90) < 0.001);
  assert.equal(resolveCommercialDiscountAmount("site", 10), 10);
});

test("normalizeNearZero elimina resíduos de ponto flutuante negativos (-0,00)", () => {
  assert.equal(normalizeNearZero(-3.552713678800501e-15), 0);
  assert.equal(Object.is(normalizeNearZero(-0.0001), 0), true);
  assert.equal(normalizeNearZero(-1.25), -1.25);
  assert.equal(normalizeNearZero(6.72), 6.72);
});
