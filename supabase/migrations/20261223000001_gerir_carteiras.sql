-- Gerir carteiras (23/12/2026).
--
-- A principal é fixa; satélites se criam, renomeiam e apagam. Cada carteira (e a
-- previdência) tem um peso-alvo no total investido nelas, e cada uma tem os próprios
-- blocos com peso na carteira e ativos com peso no bloco, como já era na principal.
-- Apagar uma satélite manda os ativos e o histórico dela para "Não alocados", uma
-- carteira oculta sem meta.

-- 1. Peso-alvo de cada carteira e a carteira dos não alocados -----------------------
alter table public.bolso drop constraint bolso_tipo_check;
alter table public.bolso add constraint bolso_tipo_check
  check (tipo in ('carteira_principal', 'carteira_satelite', 'reserva', 'projeto', 'amortizacao',
                  'previdencia', 'nao_alocados'));

alter table public.bolso add column peso_meta numeric(6,4) check (peso_meta is null or peso_meta between 0 and 1);
comment on column public.bolso.peso_meta is
  'Peso-alvo no total das carteiras (principal, satélites, previdência). Nulo nos outros bolsos.';

-- Até alguém definir as metas, tudo na principal: o aporte continua indo só para ela.
update public.bolso
   set peso_meta = case when tipo = 'carteira_principal' then 1 else 0 end
 where tipo in ('carteira_principal', 'carteira_satelite', 'previdencia');

insert into public.bolso (nome, tipo, conta_na_poupanca, peso_meta)
values ('Não alocados', 'nao_alocados', true, 0);

-- Num banco novo (db reset) as carteiras só viriam no seed, depois das migrations, e
-- os blocos da principal precisam dela já aqui: cria se faltar (o seed pula a que existe).
insert into public.bolso (nome, tipo, conta_na_poupanca, peso_meta)
select 'Carteira Principal', 'carteira_principal', true, 1
 where not exists (select 1 from public.bolso where tipo = 'carteira_principal');

-- Uma principal e uma "Não alocados", no máximo.
create unique index bolso_tipo_unico_idx on public.bolso (tipo)
 where tipo in ('carteira_principal', 'nao_alocados', 'previdencia');

-- 2. Todo bloco tem carteira (antes, nulo = principal) -------------------------------
update public.bloco
   set bolso_id = (select id from public.bolso where tipo = 'carteira_principal')
 where bolso_id is null;
drop index public.bloco_carteira_nome_idx;
alter table public.bloco alter column bolso_id set not null;
alter table public.bloco add constraint bloco_carteira_nome_key unique (bolso_id, nome);
comment on column public.bloco.bolso_id is 'Carteira do bloco.';

-- 3. Distribuição entre carteiras: real × meta --------------------------------------
-- Base: principal, satélites, previdência e não alocados (a reserva fica fora).
create function public.distribuicao_carteiras()
returns table (bolso_id bigint, nome text, tipo text, valor_brl numeric, peso_real numeric, peso_meta numeric)
language sql
stable
security invoker
set search_path = public
as $$
  with p as (select p.bolso_id, sum(coalesce(p.valor_brl, 0)) as valor from posicao_carteira() p group by p.bolso_id),
  b as (
    select b.id, b.nome, b.tipo, coalesce(b.peso_meta, 0) as peso_meta, coalesce(p.valor, 0) as valor
      from bolso b
      left join p on p.bolso_id = b.id
     where b.tipo in ('carteira_principal', 'carteira_satelite', 'previdencia', 'nao_alocados')
  ),
  t as (select nullif(sum(valor), 0) as total from b)
  select b.id, b.nome, b.tipo, round(b.valor, 2), round(b.valor / t.total, 6), b.peso_meta
    from b, t
   order by case b.tipo when 'carteira_principal' then 0 when 'carteira_satelite' then 1
                        when 'previdencia' then 2 else 3 end, b.id;
$$;

-- 4. Aporte entre carteiras --------------------------------------------------------
-- Cada carteira recebe na proporção do que falta para chegar à meta depois do aporte
-- (como sugestao_aporte faz com os ativos de uma carteira). Dentro dela, o ativo
-- sugerido é o mais abaixo da meta; sem metas na carteira, só se ela tiver um ativo.
create function public.sugestao_aporte_carteiras(p_valor numeric)
returns table (bolso_id bigint, nome text, tipo text, valor_atual numeric, peso_real numeric, peso_meta numeric,
               sugerido_brl numeric, ativo_id bigint, ticker text)
language sql
stable
security invoker
set search_path = public
as $$
  with d as (select * from distribuicao_carteiras()),
  t as (select coalesce(sum(valor_brl), 0) + p_valor as novo from d),
  f as (
    select d.*, greatest(t.novo * d.peso_meta - d.valor_brl, 0) as deficit
      from d, t
  ),
  s as (select nullif(sum(deficit), 0) as soma from f),
  c as (
    select f.*, case when s.soma is null then 0 else round(p_valor * f.deficit / s.soma, 2) end as sugerido
      from f, s
     where f.tipo <> 'nao_alocados'
  )
  select c.bolso_id, c.nome, c.tipo, c.valor_brl, c.peso_real, c.peso_meta, c.sugerido,
         coalesce(m.ativo_id, u.ativo_id), coalesce(m.ticker, u.ticker)
    from c
    left join lateral (
      select x.ativo_id, x.ticker from sugestao_aporte(greatest(c.sugerido, 0.01), c.bolso_id) x
       order by x.sugerido_brl desc limit 1
    ) m on true
    left join lateral (
      select a.id as ativo_id, a.ticker from ativo a
       where a.bolso_id = c.bolso_id and a.ativo
         and (select count(*) from ativo y where y.bolso_id = c.bolso_id and y.ativo) = 1
    ) u on true
   order by case c.tipo when 'carteira_principal' then 0 when 'carteira_satelite' then 1 else 2 end, c.bolso_id;
$$;

-- 5. Criar, renomear e repesar carteiras -------------------------------------------
-- p_carteiras: [{"id": 3 ou null, "nome": "...", "peso": 0.8}, ...]. Sem id cria uma
-- satélite (e a põe nos objetivos que contam a principal). Os pesos somam 1.
create function public.salvar_carteiras(p_carteiras jsonb)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  e      jsonb;
  v_id   bigint;
  v_soma numeric;
begin
  select coalesce(sum((x ->> 'peso')::numeric), 0) into v_soma from jsonb_array_elements(p_carteiras) x;
  if abs(v_soma - 1) > 0.0005 then
    raise exception 'Os pesos das carteiras somam %, e não 100%%.', round(v_soma * 100, 1);
  end if;

  for e in select * from jsonb_array_elements(p_carteiras) loop
    if nullif(e ->> 'id', '') is null then
      insert into bolso (nome, tipo, conta_na_poupanca, peso_meta)
      values (trim(e ->> 'nome'), 'carteira_satelite', true, (e ->> 'peso')::numeric)
      returning id into v_id;
      insert into objetivo_bolso (objetivo_id, bolso_id)
      select ob.objetivo_id, v_id
        from objetivo_bolso ob join bolso b on b.id = ob.bolso_id
       where b.tipo = 'carteira_principal'
      on conflict do nothing;
    else
      update bolso
         set nome = case when tipo = 'carteira_satelite' then coalesce(nullif(trim(e ->> 'nome'), ''), nome) else nome end,
             peso_meta = (e ->> 'peso')::numeric
       where id = (e ->> 'id')::bigint
         and tipo in ('carteira_principal', 'carteira_satelite', 'previdencia');
    end if;
  end loop;
end;
$$;

-- 6. Apagar uma satélite -----------------------------------------------------------
-- Ativos, histórico, aportes, orçamento e fotos do patrimônio passam para "Não
-- alocados"; os blocos dela somem; o peso-alvo dela vai para a principal. Devolve
-- quantos ativos foram.
create function public.apagar_carteira(p_bolso_id bigint)
returns int
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_na   bigint := (select id from bolso where tipo = 'nao_alocados');
  v_nome text := (select nome from bolso where tipo = 'nao_alocados');
  v_n    int;
begin
  if not exists (select 1 from bolso where id = p_bolso_id and tipo = 'carteira_satelite') then
    raise exception 'Só uma carteira satélite pode ser apagada.';
  end if;

  update ativo set bolso_id = v_na, bloco_id = null where bolso_id = p_bolso_id;
  get diagnostics v_n = row_count;
  delete from bloco where bolso_id = p_bolso_id;
  update historico_investimento set bolso_id = v_na where bolso_id = p_bolso_id;
  update transferencia set bolso_id = v_na where bolso_id = p_bolso_id;

  insert into orcamento (competencia, cenario_id, categoria_id, item_id, bolso_id, valor)
  select competencia, cenario_id, categoria_id, item_id, v_na, valor from orcamento where bolso_id = p_bolso_id
  on conflict on constraint orcamento_linha_unica do update set valor = orcamento.valor + excluded.valor;
  delete from orcamento where bolso_id = p_bolso_id;

  insert into patrimonio_mes (competencia, bolso_id, bem_id, grupo, nome, valor)
  select competencia, v_na, null, grupo, v_nome, valor from patrimonio_mes where bolso_id = p_bolso_id
  on conflict on constraint patrimonio_mes_unico do update set valor = patrimonio_mes.valor + excluded.valor;
  delete from patrimonio_mes where bolso_id = p_bolso_id;

  insert into objetivo_bolso (objetivo_id, bolso_id)
  select objetivo_id, v_na from objetivo_bolso where bolso_id = p_bolso_id
  on conflict do nothing;
  delete from objetivo_bolso where bolso_id = p_bolso_id;

  -- O peso-alvo dela passa para a principal, e as metas seguem somando 100%.
  update bolso set peso_meta = coalesce(peso_meta, 0) + coalesce((select peso_meta from bolso where id = p_bolso_id), 0)
   where tipo = 'carteira_principal';
  delete from bolso where id = p_bolso_id;
  return v_n;
end;
$$;

-- 7. Blocos e metas de uma carteira, de uma vez ----------------------------------
-- p_blocos: [{"id": 1 ou null, "chave": "n1", "nome": "...", "peso": 0.35}, ...] —
--   todos os blocos que a carteira deve ter; os que não vierem são apagados.
-- p_ativos: [{"ativo_id": 7, "bloco": "n1" ou "12" ou null, "peso": 0.5, "bolso_id": 3}, ...]
--   "bloco" é a chave de um bloco novo ou o id de um existente; bolso_id diferente
--   do da carteira move o ativo (e o histórico dele) para lá, sem bloco.
-- Com metas, os blocos somam 1. Sem blocos (ou todos zerados), a carteira fica sem meta.
create function public.salvar_metas_carteira(p_bolso_id bigint, p_blocos jsonb, p_ativos jsonb)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  e      jsonb;
  v_id   bigint;
  v_soma numeric;
  v_mapa jsonb := '{}';
  v_tipo text := (select tipo from bolso where id = p_bolso_id);
begin
  if v_tipo is null or v_tipo not in ('carteira_principal', 'carteira_satelite', 'previdencia', 'nao_alocados') then
    raise exception 'Carteira inválida.';
  end if;
  if v_tipo = 'nao_alocados' and jsonb_array_length(coalesce(p_blocos, '[]')) > 0 then
    raise exception 'Não alocados não tem blocos.';
  end if;
  select coalesce(sum((x ->> 'peso')::numeric), 0) into v_soma from jsonb_array_elements(coalesce(p_blocos, '[]')) x;
  if v_soma > 0 and abs(v_soma - 1) > 0.0005 then
    raise exception 'Os blocos somam %, e não 100%%.', round(v_soma * 100, 1);
  end if;

  -- Blocos que saem: os ativos deles ficam sem bloco.
  update ativo set bloco_id = null
   where bolso_id = p_bolso_id
     and bloco_id in (select b.id from bloco b
                       where b.bolso_id = p_bolso_id
                         and b.id::text not in (select x ->> 'id' from jsonb_array_elements(coalesce(p_blocos, '[]')) x
                                                 where x ->> 'id' is not null));
  delete from bloco b
   where b.bolso_id = p_bolso_id
     and b.id::text not in (select x ->> 'id' from jsonb_array_elements(coalesce(p_blocos, '[]')) x
                             where x ->> 'id' is not null);

  -- Nomes trocados podem colidir no meio do caminho (A↔B): renomeia em duas passadas.
  update bloco b set nome = '~' || b.id
   where b.bolso_id = p_bolso_id;

  for e in select x from jsonb_array_elements(coalesce(p_blocos, '[]')) with ordinality as t(x, n) order by n loop
    if nullif(e ->> 'id', '') is null then
      insert into bloco (nome, bolso_id, peso_meta, ordem)
      values (trim(e ->> 'nome'), p_bolso_id, (e ->> 'peso')::numeric, 0)
      returning id into v_id;
    else
      v_id := (e ->> 'id')::bigint;
      update bloco set nome = trim(e ->> 'nome'), peso_meta = (e ->> 'peso')::numeric
       where id = v_id and bolso_id = p_bolso_id;
    end if;
    v_mapa := v_mapa || jsonb_build_object(coalesce(e ->> 'chave', e ->> 'id'), v_id, v_id::text, v_id);
  end loop;

  -- Ordem: a de chegada.
  update bloco b set ordem = o.n
    from (select (v_mapa ->> coalesce(x ->> 'chave', x ->> 'id'))::bigint as id, n
            from jsonb_array_elements(coalesce(p_blocos, '[]')) with ordinality as t(x, n)) o
   where b.id = o.id;

  for e in select * from jsonb_array_elements(coalesce(p_ativos, '[]')) loop
    v_id := (e ->> 'ativo_id')::bigint;
    if nullif(e ->> 'bolso_id', '') is not null and (e ->> 'bolso_id')::bigint <> p_bolso_id then
      perform mover_ativo(v_id, (e ->> 'bolso_id')::bigint);
    else
      update ativo
         set bloco_id = (v_mapa ->> (e ->> 'bloco'))::bigint,
             peso_no_bloco = coalesce((e ->> 'peso')::numeric, 0)
       where id = v_id and bolso_id = p_bolso_id;
    end if;
  end loop;
end;
$$;

-- Leva um ativo (e o histórico de antes da posição de partida) para outra carteira, sem bloco.
create function public.mover_ativo(p_ativo_id bigint, p_bolso_id bigint)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_de     bigint := (select bolso_id from ativo where id = p_ativo_id);
  v_ticker text := (select ticker from ativo where id = p_ativo_id);
begin
  if not exists (select 1 from bolso where id = p_bolso_id
                  and tipo in ('carteira_principal', 'carteira_satelite', 'previdencia', 'nao_alocados')) then
    raise exception 'Carteira inválida.';
  end if;
  if v_de is null or v_de = p_bolso_id then return; end if;
  update ativo set bolso_id = p_bolso_id, bloco_id = null, peso_no_bloco = null where id = p_ativo_id;
  update historico_investimento set bolso_id = p_bolso_id where bolso_id = v_de and ticker = v_ticker;
end;
$$;

-- 8. A carteira padrão de alocacao_carteira volta a ser achada pelo tipo (sem mudança de saída).
create or replace function public.alocacao_carteira(p_bolso_id bigint default null)
returns table (
  ativo_id    bigint,
  ticker      text,
  nome        text,
  moeda       text,
  bloco_id    bigint,
  bloco       text,
  bloco_ordem int,
  quantidade  numeric,
  preco       numeric,
  preco_em    date,
  valor_brl   numeric,
  custo_brl   numeric,
  peso_real   numeric,
  peso_meta   numeric
)
language sql
stable
security invoker
set search_path = public
as $$
  with alvo as (
    select coalesce(p_bolso_id, (select id from bolso where tipo = 'carteira_principal')) as id
  ),
  pos as (
    select p.* from posicao_carteira() p, alvo where p.bolso_id = alvo.id
  ),
  soma_bloco as (
    select bloco_id, sum(coalesce(peso_no_bloco, 0)) as s from pos where bloco_id is not null group by bloco_id
  ),
  total as (select nullif(sum(coalesce(valor_brl, 0)), 0) as t from pos)
  select p.ativo_id, p.ticker, p.nome, p.moeda, p.bloco_id, p.bloco, k.ordem,
         p.quantidade, p.preco, p.preco_em, p.valor_brl, p.custo_brl,
         round(coalesce(p.valor_brl, 0) / (select t from total), 6),
         round(case when sb.s > 0 then k.peso_meta * coalesce(p.peso_no_bloco, 0) / sb.s else 0 end, 6)
    from pos p
    left join bloco k on k.id = p.bloco_id
    left join soma_bloco sb on sb.bloco_id = p.bloco_id
   order by k.ordem nulls last, p.ticker;
$$;

revoke execute on function public.distribuicao_carteiras() from public, anon;
revoke execute on function public.sugestao_aporte_carteiras(numeric) from public, anon;
revoke execute on function public.salvar_carteiras(jsonb) from public, anon;
revoke execute on function public.apagar_carteira(bigint) from public, anon;
revoke execute on function public.salvar_metas_carteira(bigint, jsonb, jsonb) from public, anon;
revoke execute on function public.mover_ativo(bigint, bigint) from public, anon;
grant execute on function public.distribuicao_carteiras() to authenticated;
grant execute on function public.sugestao_aporte_carteiras(numeric) to authenticated;
grant execute on function public.salvar_carteiras(jsonb) to authenticated;
grant execute on function public.apagar_carteira(bigint) to authenticated;
grant execute on function public.salvar_metas_carteira(bigint, jsonb, jsonb) to authenticated;
grant execute on function public.mover_ativo(bigint, bigint) to authenticated;
