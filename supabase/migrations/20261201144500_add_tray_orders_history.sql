-- Tabela permanente para histórico completo de pedidos da Tray Commerce
-- Resolve a limitação de 90 dias do endpoint de listagem GET /web_api/orders
-- LGPD: Não armazena PII do cliente (nome, CPF, e-mail, telefone ou endereço)

CREATE TABLE IF NOT EXISTS public.tray_orders_history (
  tray_order_id INTEGER PRIMARY KEY,
  order_date DATE NOT NULL,
  order_hour TEXT,
  status TEXT NOT NULL DEFAULT '',
  point_sale TEXT NOT NULL DEFAULT '',
  total NUMERIC(12, 2) NOT NULL DEFAULT 0,
  partial_total NUMERIC(12, 2) NOT NULL DEFAULT 0,
  discount NUMERIC(12, 2) NOT NULL DEFAULT 0,
  shipment TEXT,
  shipment_value NUMERIC(12, 2) NOT NULL DEFAULT 0,
  customer_city TEXT,
  customer_state TEXT,
  products_sold JSONB NOT NULL DEFAULT '[]'::jsonb,
  tray_modified_at TEXT,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_tray_orders_history_order_date
  ON public.tray_orders_history (order_date DESC);

CREATE INDEX IF NOT EXISTS idx_tray_orders_history_status
  ON public.tray_orders_history (status);

-- Habilita RLS (acesso exclusivamente via service_role no backend)
ALTER TABLE public.tray_orders_history ENABLE ROW LEVEL SECURITY;
