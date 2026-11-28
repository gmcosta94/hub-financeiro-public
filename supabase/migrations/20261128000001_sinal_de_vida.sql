-- Sinal de vida: o plano gratuito do Supabase pausa o projeto depois de uma semana
-- sem atividade no banco. Um Worker agendado no Cloudflare (app/worker/manter-ativo.js)
-- chama manter_ativo() algumas vezes por dia; a função só anota a hora da chamada,
-- sem ler nem devolver nenhum dado da casa.

create table public.sinal_de_vida (
  id     int primary key default 1 check (id = 1),  -- uma linha só
  em     timestamptz not null default now(),
  vezes  bigint not null default 0
);
insert into public.sinal_de_vida (id) values (1);
select public.aplicar_acesso_padrao('sinal_de_vida');

-- Única função, além do atalho do Apple Pay, que uma chamada anônima alcança: ela
-- só mexe na linha acima. security definer porque o anônimo não escreve em tabela
-- nenhuma.
create function public.manter_ativo()
returns timestamptz
language sql
security definer
set search_path = public
as $$
  update sinal_de_vida set em = now(), vezes = vezes + 1 where id = 1 returning em;
$$;

revoke execute on function public.manter_ativo() from public;
grant execute on function public.manter_ativo() to anon, authenticated;
