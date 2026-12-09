-- Campanha exclusiva de um cliente (acordo comercial), com limite de pedidos.
-- Ex.: tabela 500 kg liberada sem peso mínimo por 6 pedidos. Os pedidos são contados
-- no histórico de vendas do cliente a partir da data de início; atingido o limite,
-- a campanha deixa de valer para ele. Sem data de fim só quando há limite de pedidos.
alter table public.campanhas_comerciais
  add column if not exists cliente_id uuid references public.clientes(id) on delete cascade,
  add column if not exists limite_pedidos integer;

alter table public.campanhas_comerciais drop constraint if exists campanhas_limite_pedidos_valido;
alter table public.campanhas_comerciais add constraint campanhas_limite_pedidos_valido
  check (limite_pedidos is null or (limite_pedidos between 1 and 99 and cliente_id is not null));

alter table public.campanhas_comerciais alter column fim drop not null;
alter table public.campanhas_comerciais drop constraint if exists campanhas_fim_ou_limite;
alter table public.campanhas_comerciais add constraint campanhas_fim_ou_limite
  check (fim is not null or limite_pedidos is not null);

create index if not exists campanhas_comerciais_cliente_idx
  on public.campanhas_comerciais(cliente_id) where cliente_id is not null;
