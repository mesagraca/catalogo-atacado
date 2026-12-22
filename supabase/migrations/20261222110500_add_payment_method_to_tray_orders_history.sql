-- Armazena a forma de pagamento real de cada pedido sincronizado da Tray Commerce
-- Permite aplicar exatamente as tarifas oficiais Tray Pagamentos por meio de pagamento
-- (Pix 0,95% mín. R$ 1,60 | Cartão 30d 4,39% + R$ 0,39 | Boleto R$ 2,99 | PDV/Manual 1,25%)

ALTER TABLE public.tray_orders_history
  ADD COLUMN IF NOT EXISTS payment_method TEXT,
  ADD COLUMN IF NOT EXISTS payment_method_type TEXT;
