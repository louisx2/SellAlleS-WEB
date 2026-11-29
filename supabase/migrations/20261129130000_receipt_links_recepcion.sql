-- Enlaces cortos para el recibo de recepción de una orden de Servicios.
--
-- receipt-link ya comparte la factura, el plan, el estado y el recibo de un
-- abono. Ahora también el recibo de recepción: el PDF va a
-- comprobantes/<empresa>/servicios/<orden>.pdf y su enlace guarda la orden en
-- service_id. Cada enlace sigue siendo de UN documento.
--
-- La función `c` abre el enlace por storage_path, así que no cambia. Borrar la
-- orden borra sus enlaces (igual que con la venta).

set local lock_timeout = '5s';

alter table public.receipt_links
  add column service_id uuid references public.services(id) on delete cascade;

create index receipt_links_service_idx on public.receipt_links(service_id) where service_id is not null;

alter table public.receipt_links drop constraint receipt_links_un_documento;
alter table public.receipt_links
  add constraint receipt_links_un_documento
  check (num_nonnulls(sale_id, loan_payment_id, credit_payment_id, service_id) = 1);
