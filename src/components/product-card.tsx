"use client";

import { useState } from "react";
import Link from "next/link";
import type { Product, Variation } from "@/types/catalog";
import { ArrowUpRightIcon, BagIcon, WhatsAppIcon } from "./ui-icons";
import { whatsappUrl } from "@/lib/whatsapp";

const money = (value: number | null) =>
  value == null
    ? "Sob consulta"
    : new Intl.NumberFormat("pt-BR", {
        style: "currency",
        currency: "BRL",
      }).format(value);
function Swatch({
  variation,
  selected,
  onClick,
}: {
  variation: Variation;
  selected: boolean;
  onClick: () => void;
}) {
  return (
    <button
      className={`swatch ${variation.pattern} ${selected ? "selected" : ""}`}
      onClick={onClick}
      title={`${variation.pattern} ${variation.name}`}
      aria-label={`${variation.pattern} ${variation.name}`}
      style={{ "--swatch": variation.hex } as React.CSSProperties}
    />
  );
}

import { useWholesaleCart } from "@/context/wholesale-cart-context";

/**
 * Renders a wholesale catalog product card for both single items and full kits.
 *
 * @description
 * Displays product imagery, SKU reference, wholesale/retail pricing block
 * (always including the kit total price and discount badge for Jogos/Kits),
 * clickable per-piece breakdown links when `game_items` are present, color
 * swatches, and cart/WhatsApp action buttons.
 *
 * @param {object} props - Component properties
 * @param {Product} props.product - Catalog product to display
 * @param {boolean} [props.print=false] - Print catalog mode flag
 * @returns {JSX.Element} Product card article element
 * @example
 * <ProductCard product={kitProduct} />
 * @since v1.0.0
 * @category Catalog
 */
export function ProductCard({
  product,
  print = false,
}: {
  product: Product;
  print?: boolean;
}) {
  const { addItem } = useWholesaleCart();
  const [selected, setSelected] = useState<Variation | undefined>(
    product.variations?.[0],
  );
  const [editorialImage, setEditorialImage] = useState(
    product.editorial_image_url ?? null,
  );
  const variations = product.variations ?? [];
  const visibleVariations = variations.slice(0, 6);
  const productUrl = `/catalogo/${product.id}`;
  const isGame = Boolean(product.game_items?.length);
  const hasColorInfo = variations.length > 1;
  const whatsappHref = whatsappUrl(
    {
      ...product,
      color_name: selected
        ? `${selected.pattern === "xadrez" ? "Xadrez" : "Liso"} ${selected.name}`
        : product.color_name,
    },
    1,
  );
  const discount =
    product.retail_price != null &&
    product.wholesale_price != null &&
    product.retail_price > product.wholesale_price
      ? Math.round((1 - product.wholesale_price / product.retail_price) * 100)
      : null;
  return (
    <article className="product-card">
      <Link
        className={`product-image product-open ${editorialImage ? "has-editorial" : ""}`}
        href={productUrl}
        aria-label={`Ver ${product.name}`}
      >
        {product.image_url ? (
          <img
            className="product-image-main"
            src={product.image_url}
            alt={product.name}
            loading={print ? "eager" : "lazy"}
            decoding={print ? "sync" : "async"}
          />
        ) : (
          <div className="image-placeholder">Imagem em atualização</div>
        )}
        {editorialImage && (
          <img
            className="product-image-editorial"
            src={editorialImage}
            alt={`Produto ${product.name} em uso`}
            loading={print ? "eager" : "lazy"}
            decoding={print ? "sync" : "async"}
            onError={() => setEditorialImage(null)}
          />
        )}
        <span>Ver produto</span>
      </Link>
      <div className="product-info">
        <div className="product-topline">
          <span>{product.collection || product.category}</span>
          {(product.sku || product.id) && (
            <span
              className="product-ref-code"
              title={`Código de referência: ${product.sku || product.id}`}
            >
              REF: {product.sku ? product.sku.replace(/^MG-/, "") : product.id.slice(0, 8)}
            </span>
          )}
        </div>
        <h3>{product.name}</h3>
        {print && product.description && (
          <p className="print-product-desc">{product.description}</p>
        )}
        {print && (product.materials?.length || product.dimensions?.length) ? (
          <div className="print-product-specs">
            {product.materials?.map((m) => (
              <span key={m.label}><strong>{m.label}:</strong> {m.value}</span>
            ))}
            {product.dimensions?.map((d) => (
              <span key={d.label}><strong>{d.label}:</strong> {d.value}</span>
            ))}
          </div>
        ) : null}
        <div className="product-commerce">
          <div className="commerce-wholesale-box">
            <span>
              {product.wholesale_price == null
                ? "Preço"
                : isGame
                ? "Total atacado"
                : product.kit_quantity
                ? "Atacado por unidade"
                : "Preço atacado"}
            </span>
            <div className="wholesale-price-row">
              <strong>{money(product.wholesale_price)}</strong>
              {discount != null && <b className="discount-pill">{discount}% OFF</b>}
            </div>
          </div>
          {product.retail_price != null && (
            <div className="commerce-retail-box">
              <span>Preço varejo</span>
              <s className="retail-price-val">{money(product.retail_price)}</s>
            </div>
          )}
        </div>
        {isGame && (
          <div className="game-price-list" aria-label="Valores por item do jogo">
            <span>Jogo completo · preços por item</span>
            {product.game_items!.map((item) => {
              const labelShort = item.label.replace(/\s*\(.*?\)/, "").trim();
              const pricesSpan = (
                <span className="game-item-card-prices">
                  {item.retail_price != null && (
                    <s className="game-item-card-retail">{money(item.retail_price)}</s>
                  )}
                  <b>{money(item.wholesale_price)}</b>
                </span>
              );

              return item.product_id && !print ? (
                <Link
                  className="game-item-card-link"
                  href={`/catalogo/${item.product_id}`}
                  key={item.label}
                  title={`Ver ${labelShort} avulso`}
                >
                  <small className="game-item-card-label">
                    {labelShort}
                    <span className="game-item-link-arrow" aria-hidden="true">↗</span>
                  </small>
                  {pricesSpan}
                </Link>
              ) : (
                <p key={item.label}>
                  <small>{labelShort}</small>
                  {pricesSpan}
                </p>
              );
            })}
          </div>
        )}
        {product.kit_quantity && (
          <p className="kit-unit-note">
            Kit com {product.kit_quantity} unidades · valor por peça
          </p>
        )}
        {hasColorInfo && (
          <>
            <div className="product-divider" />
            <div className="variation-picker">
              <span>Variações no mesmo preço</span>
              <div className="swatch-row">
                {visibleVariations.map((v) => (
                  <Swatch
                    key={`${v.pattern}-${v.name}`}
                    variation={v}
                    selected={
                      selected?.name === v.name &&
                      selected?.pattern === v.pattern
                    }
                    onClick={() => setSelected(v)}
                  />
                ))}
                {variations.length > visibleVariations.length && (
                  <Link
                    className="more-swatches"
                    href={productUrl}
                    aria-label={`Ver mais ${variations.length - visibleVariations.length} variações`}
                  >
                    +{variations.length - visibleVariations.length}
                  </Link>
                )}
              </div>
            </div>
          </>
        )}
        <div className="card-bottom">
          {!print && (
            <div className="card-actions">
              <Link className="product-cta" href={productUrl}>
                Ver produto <ArrowUpRightIcon />
              </Link>
              <button
                type="button"
                className="product-add-cart-btn"
                onClick={() => addItem(product, selected, 1)}
                title="Adicionar à sacola de pedido de atacado"
                aria-label={`Adicionar ${product.name} ao pedido`}
              >
                <BagIcon /> + Adicionar ao pedido
              </button>
              <a
                className="product-whatsapp"
                href={whatsappHref}
                target="_blank"
                rel="noreferrer"
                title="Pedir direto no WhatsApp"
                aria-label={`Pedir ${product.name} no WhatsApp`}
              >
                <WhatsAppIcon /> Pedir avulso no WhatsApp
              </a>
            </div>
          )}
        </div>
      </div>
    </article>
  );
}
