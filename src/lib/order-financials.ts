import type { SalesChannel } from "@/types/dashboard";

/**
 * Normaliza resíduos de ponto flutuante próximos de zero (ex.: `-3.55e-15`) para `0`.
 *
 * @description
 * Evita exibição de `-R$ 0,00` ou `-0,0%` e falso disparo de alertas visuais de prejuízo
 * quando diferenças aritméticas em IEEE-754 resultam em valores negativos infinitesimais.
 *
 * @param {number} value - Valor numérico a ser normalizado
 * @param {number} [epsilon=0.005] - Tolerância absoluta abaixo da qual o valor vira zero
 * @returns {number} Valor original ou `0` quando `Math.abs(value) < epsilon`
 * @throws {never} Não lança exceções
 * @example
 * normalizeNearZero(-3.55e-15); // 0
 * normalizeNearZero(6.72); // 6.72
 * @since v4.5.0
 * @category Financial
 */
export function normalizeNearZero(value: number, epsilon = 0.005): number {
  if (!Number.isFinite(value)) return 0;
  return Math.abs(value) < epsilon ? 0 : value;
}

/**
 * Retorna o desconto comercial efetivamente suportado pela loja (em R$) no pedido.
 *
 * @description
 * Na Tray Commerce, o campo `order.discount` tem significados distintos conforme o canal:
 * 1. Em canais diretos (`site` e `grupo_vip`), representa desconto comercial real concedido
 *    pela loja ao comprador (cupom próprio ou negociação direta) e reduz o faturamento.
 * 2. Em marketplaces (`shopee`, `mercadolivre` e `tiktok`), armazena subsídios pagos pela
 *    plataforma (Frete Grátis Extra Shopee, Cupons da Shopee, Moedas Shopee) ou a etiqueta de
 *    frete do Mercado Envios (já descontada separadamente em `sellerShippingCost`).
 *    Nesses canais, o desconto comercial sobre `partial_total` é `0`.
 *
 * @param {SalesChannel} channel - Canal de venda normalizado do pedido
 * @param {number} discountValue - Valor bruto do campo `discount` vindo da Tray
 * @returns {number} Desconto comercial real (em R$) suportado pelo vendedor
 * @throws {never} Não lança exceções
 * @example
 * resolveCommercialDiscountAmount("shopee", 8.4); // 0
 * resolveCommercialDiscountAmount("grupo_vip", 120); // 120
 * @since v4.5.0
 * @category Financial
 */
export function resolveCommercialDiscountAmount(
  channel: SalesChannel,
  discountValue: number,
): number {
  const isDirectStoreChannel = channel === "site" || channel === "grupo_vip";
  if (!isDirectStoreChannel || !Number.isFinite(discountValue) || discountValue <= 0) {
    return 0;
  }
  return discountValue;
}

/**
 * Calcula o fator multiplicador de desconto comercial real aplicado ao preço dos itens.
 *
 * @description
 * Determina quanto do preço de lista (`ProductsSold.price`) corresponde ao faturamento líquido
 * antes das taxas de canal:
 * - Para `shopee`, `mercadolivre` e `tiktok`, retorna `1` (evitando abater frete grátis ou
 *   cupons/moedas subsidiados pela plataforma do faturamento do vendedor).
 * - Para `site` e `grupo_vip`, aplica a razão `(productsSubtotal - discountValue) / productsSubtotal`
 *   limitada ao intervalo `[0, 1]`.
 *
 * @param {SalesChannel} channel - Canal de venda normalizado do pedido
 * @param {number} productsSubtotal - Subtotal bruto dos produtos (`partial_total`)
 * @param {number} discountValue - Valor bruto do campo `discount` vindo da Tray
 * @returns {number} Fator multiplicador no intervalo `[0, 1]`
 * @throws {never} Não lança exceções
 * @example
 * // Pedido #665 Shopee: partial_total=44.80, discount=8.40 (frete grátis Shopee + R$ 0,01 moedas)
 * resolveSellerCommercialDiscountRatio("shopee", 44.8, 8.4); // 1
 * // Pedido #661 Grupo VIP: partial_total=330.00, discount=120.00 (desconto comercial real)
 * resolveSellerCommercialDiscountRatio("grupo_vip", 330, 120); // 0.636363...
 * @since v4.5.0
 * @category Financial
 */
export function resolveSellerCommercialDiscountRatio(
  channel: SalesChannel,
  productsSubtotal: number,
  discountValue: number,
): number {
  const commercialDiscount = resolveCommercialDiscountAmount(channel, discountValue);
  if (productsSubtotal <= 0 || commercialDiscount <= 0) {
    return 1;
  }
  return Math.max(0, Math.min(1, (productsSubtotal - commercialDiscount) / productsSubtotal));
}
