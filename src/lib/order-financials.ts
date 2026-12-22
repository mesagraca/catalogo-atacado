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
 *    Além disso, descontos de forma de pagamento (ex.: 10% OFF no Pix) podem vir abatidos
 *    diretamente em `order.total` com `discount = 0`; quando `productsSubtotal` e `orderTotal`
 *    são informados e `(orderTotal - shipmentValue) < productsSubtotal`, o desconto implícito
 *    é apurado automaticamente.
 * 2. Em marketplaces (`shopee`, `mercadolivre` e `tiktok`), armazena subsídios pagos pela
 *    plataforma (Frete Grátis Extra Shopee, Cupons da Shopee, Moedas Shopee) ou a etiqueta de
 *    frete do Mercado Envios (já descontada separadamente em `sellerShippingCost`).
 *    Nesses canais, o desconto comercial sobre `partial_total` é `0`.
 *
 * @param {SalesChannel} channel - Canal de venda normalizado do pedido
 * @param {number} discountValue - Valor bruto do campo `discount` vindo da Tray
 * @param {number} [productsSubtotal] - Subtotal bruto dos produtos (`partial_total`)
 * @param {number} [orderTotal] - Total efetivamente pago pelo cliente (`order.total`)
 * @param {number} [shipmentValue] - Valor do frete cobrado no pedido (`order.shipment_value`)
 * @returns {number} Desconto comercial real (em R$) suportado pelo vendedor
 * @throws {never} Não lança exceções
 * @example
 * resolveCommercialDiscountAmount("shopee", 8.4); // 0
 * resolveCommercialDiscountAmount("grupo_vip", 120); // 120
 * resolveCommercialDiscountAmount("site", 0, 502.6, 452.34, 0); // 50.26
 * @since v4.5.0
 * @category Financial
 */
export function resolveCommercialDiscountAmount(
  channel: SalesChannel,
  discountValue: number,
  productsSubtotal?: number,
  orderTotal?: number,
  shipmentValue?: number,
): number {
  const isDirectStoreChannel = channel === "site" || channel === "grupo_vip";
  if (!isDirectStoreChannel) {
    return 0;
  }
  if (Number.isFinite(discountValue) && discountValue > 0) {
    return discountValue;
  }
  if (
    productsSubtotal != null &&
    orderTotal != null &&
    Number.isFinite(productsSubtotal) &&
    Number.isFinite(orderTotal) &&
    productsSubtotal > 0 &&
    orderTotal > 0
  ) {
    const safeShip = shipmentValue != null && Number.isFinite(shipmentValue) ? Math.max(0, shipmentValue) : 0;
    const paidProductsNet = Math.max(0, orderTotal - safeShip);
    const implicitDiscount = productsSubtotal - paidProductsNet;
    if (implicitDiscount > 0.01) {
      return Number(implicitDiscount.toFixed(2));
    }
  }
  return 0;
}

/**
 * Calcula o fator multiplicador de desconto comercial real aplicado ao preço dos itens.
 *
 * @description
 * Determina quanto do preço de lista (`ProductsSold.price`) corresponde ao faturamento líquido
 * antes das taxas de canal:
 * - Para `shopee`, `mercadolivre` e `tiktok`, retorna `1` (evitando abater frete grátis ou
 *   cupons/moedas subsidiados pela plataforma do faturamento do vendedor).
 * - Para `site` e `grupo_vip`, aplica a razão `(productsSubtotal - commercialDiscount) / productsSubtotal`
 *   (incluindo descontos implícitos de pagamento/Pix) limitada ao intervalo `[0, 1]`.
 *
 * @param {SalesChannel} channel - Canal de venda normalizado do pedido
 * @param {number} productsSubtotal - Subtotal bruto dos produtos (`partial_total`)
 * @param {number} discountValue - Valor bruto do campo `discount` vindo da Tray
 * @param {number} [orderTotal] - Total efetivamente pago pelo cliente (`order.total`)
 * @param {number} [shipmentValue] - Valor do frete cobrado no pedido (`order.shipment_value`)
 * @returns {number} Fator multiplicador no intervalo `[0, 1]`
 * @throws {never} Não lança exceções
 * @example
 * // Pedido #665 Shopee: partial_total=44.80, discount=8.40 (frete grátis Shopee + R$ 0,01 moedas)
 * resolveSellerCommercialDiscountRatio("shopee", 44.8, 8.4); // 1
 * // Pedido #701 Site Pix (10% OFF): partial_total=502.60, discount=0, total=452.34
 * resolveSellerCommercialDiscountRatio("site", 502.6, 0, 452.34, 0); // 0.9
 * @since v4.5.0
 * @category Financial
 */
export function resolveSellerCommercialDiscountRatio(
  channel: SalesChannel,
  productsSubtotal: number,
  discountValue: number,
  orderTotal?: number,
  shipmentValue?: number,
): number {
  const commercialDiscount = resolveCommercialDiscountAmount(
    channel,
    discountValue,
    productsSubtotal,
    orderTotal,
    shipmentValue,
  );
  if (productsSubtotal <= 0 || commercialDiscount <= 0) {
    return 1;
  }
  return Math.max(0, Math.min(1, (productsSubtotal - commercialDiscount) / productsSubtotal));
}
