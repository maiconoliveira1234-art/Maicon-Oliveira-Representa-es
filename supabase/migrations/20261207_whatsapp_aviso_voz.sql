-- Aviso de voz no carro. A edge function whatsapp-aviso-voz resume as mensagens novas de um cliente
-- numa frase curta e grava em whatsapp_avisos_voz. Enquanto o celular está conectado ao carro, o Tasker
-- chama aviso_voz_buscar a cada poucos segundos, recebe os avisos novos e lê em voz alta.
-- A IA só escreve avisos enquanto o celular está consultando (ultimo_poll_em recente), ou seja, dirigindo.

-- Mensagens já incluídas num aviso: uma rajada vira um aviso só e nada é anunciado duas vezes.
alter table public.whatsapp_mensagens
  add column if not exists voz_aviso_em timestamptz;

-- Chave liga/desliga, token do Tasker (funciona como senha) e a última consulta do celular.
create table if not exists public.whatsapp_aviso_voz_config (
  id boolean primary key default true check (id),
  ativo boolean not null default true
);
alter table public.whatsapp_aviso_voz_config
  add column if not exists token text not null default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
  add column if not exists ultimo_poll_em timestamptz;
alter table public.whatsapp_aviso_voz_config enable row level security;
revoke all on public.whatsapp_aviso_voz_config from anon, authenticated;
insert into public.whatsapp_aviso_voz_config default values on conflict (id) do nothing;

-- Avisos prontos para o celular ler. Só a service role e as funções abaixo mexem aqui.
create table if not exists public.whatsapp_avisos_voz (
  id bigint generated always as identity primary key,
  criado_em timestamptz not null default now(),
  cliente text,
  tipo text not null default 'outro',
  fala text not null check (length(fala) between 1 and 600),
  entregue_em timestamptz
);
create index if not exists whatsapp_avisos_voz_pendentes_idx
  on public.whatsapp_avisos_voz (criado_em) where entregue_em is null;
alter table public.whatsapp_avisos_voz enable row level security;
revoke all on public.whatsapp_avisos_voz from anon, authenticated;

-- Chamada pelo Tasker (chave publicável + token): marca que o celular está ativo e entrega os avisos
-- dos últimos 10 minutos que ainda não foram lidos. Token errado não recebe nada.
create or replace function public.aviso_voz_buscar(p_token text)
returns table (id bigint, cliente text, tipo text, fala text)
language plpgsql
security definer
set search_path = public
as $$
#variable_conflict use_column
begin
  update public.whatsapp_aviso_voz_config c set ultimo_poll_em = now()
   where c.id and c.ativo and c.token = p_token;
  if not found then
    return;
  end if;
  return query
    update public.whatsapp_avisos_voz a set entregue_em = now()
     where a.entregue_em is null and a.criado_em > now() - interval '10 minutes'
    returning a.id, a.cliente, a.tipo, a.fala;
end;
$$;

-- Teste pelo Tasker fora do carro: grava um aviso fixo, sem IA, para conferir a leitura em voz alta.
create or replace function public.aviso_voz_teste(p_token text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if not exists (select 1 from public.whatsapp_aviso_voz_config c where c.id and c.ativo and c.token = p_token) then
    return false;
  end if;
  insert into public.whatsapp_avisos_voz (cliente, tipo, fala)
  values ('Teste', 'outro', 'Teste do CRM: os avisos de voz estão funcionando.');
  return true;
end;
$$;

revoke all on function public.aviso_voz_buscar(text) from public;
revoke all on function public.aviso_voz_teste(text) from public;
grant execute on function public.aviso_voz_buscar(text) to anon, authenticated;
grant execute on function public.aviso_voz_teste(text) to anon, authenticated;

-- Dispara o aviso quando uma mensagem recebida de cliente fica pronta: texto na hora; áudio, foto ou PDF
-- quando a leitura termina ou falha de vez. Só chama a função se o celular estiver consultando (no carro),
-- usa o mesmo token do cron da transcrição e nunca impede a mensagem de ser gravada.
create or replace function public.whatsapp_aviso_voz_disparar()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_token text;
begin
  if new.direcao is distinct from 'recebida' or new.cliente_id is null or new.voz_aviso_em is not null then
    return new;
  end if;
  if not (new.tipo_mensagem = 'texto' or new.transcricao_audio is not null or new.audio_status = 'erro') then
    return new;
  end if;
  if tg_op = 'UPDATE' and (old.tipo_mensagem = 'texto' or old.transcricao_audio is not null or old.audio_status = 'erro') then
    return new;
  end if;
  if new.recebida_em < now() - interval '15 minutes' then
    return new;
  end if;
  if not exists (
    select 1 from public.whatsapp_aviso_voz_config c
     where c.id and c.ativo and c.ultimo_poll_em > now() - interval '3 minutes'
  ) then
    return new;
  end if;
  select token into v_token from public.whatsapp_audio_cron where id;
  if v_token is null then
    return new;
  end if;
  perform net.http_post(
    url := 'https://ljrzmbxposgfxcymamwk.supabase.co/functions/v1/whatsapp-aviso-voz',
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_token),
    body := jsonb_build_object('message_id', new.id),
    timeout_milliseconds := 30000
  );
  return new;
exception when others then
  raise warning 'whatsapp_aviso_voz_disparar: %', sqlerrm;
  return new;
end;
$$;

revoke all on function public.whatsapp_aviso_voz_disparar() from public, anon, authenticated;

create or replace trigger whatsapp_mensagens_aviso_voz
  after insert or update of transcricao_audio, audio_status on public.whatsapp_mensagens
  for each row execute function public.whatsapp_aviso_voz_disparar();
