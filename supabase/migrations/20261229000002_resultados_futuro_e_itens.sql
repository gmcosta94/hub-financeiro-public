-- Resultados: um ano futuro (ou os meses futuros do ano) aparece com o que já está
-- lançado neles, como previsto; o total do ano soma só até o mês atual. E os itens de
-- cada linha, para abrir as categorias (resultados_itens).

CREATE OR REPLACE FUNCTION public.resultados_ano(p_ano integer, p_conta_id bigint DEFAULT NULL::bigint)
 RETURNS TABLE(competencia date, tipo text, chave text, bloco text, posicao integer, nome text, ordem integer, sentido integer, orcado numeric, realizado numeric, anterior numeric, ganhos numeric)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  with meses as (
    select g::date as mes,
           exists (select 1 from lancamento l where l.competencia = g::date) as tem_dados,
           g::date > date_trunc('month', current_date)::date as futuro
      from generate_series(make_date(p_ano - 1, 1, 1), make_date(p_ano, 12, 1), interval '1 month') as g
  ),
  linhas as (
    select * from resultados_linhas()
  ),
  reg as (
    select r.competencia, r.chave, sum(r.valor) as valor
      from resultados_registros(make_date(p_ano - 1, 1, 1), make_date(p_ano, 12, 1), p_conta_id) r
     group by 1, 2
  ),
  -- Orçado por linha. O orçado no grupo inteiro de Poupança ou Metas (e não numa
  -- categoria ou bolso) só entra no bloco (chave nula).
  orc as (
    select o.competencia,
           case when b.id is not null then 'k' || b.id
                when c.destino in ('investimentos', 'metas') and c.pai_id is null then null
                when c.destino in ('investimentos', 'metas') then 'c' || c.id
                else 'l' || c.id end as chave,
           case when b.id is not null then case when b.conta_na_poupanca then 3 else 4 end
                when c.destino = 'investimentos' then 3
                when c.destino = 'metas' then 4
           end as bloco_ordem,
           sum(o.valor) as orcado
      from orcamento o
      left join item i      on i.id = o.item_id
      left join categoria c on c.id = coalesce(o.categoria_id, i.categoria_id)
      left join bolso b     on b.id = o.bolso_id
     where o.competencia between make_date(p_ano - 1, 1, 1) and make_date(p_ano, 12, 1)
       and c.destino is distinct from 'desconto'
     group by 1, 2, 3
  ),
  orc_grupo as (
    select o.competencia, o.bloco_ordem, sum(o.orcado) as orcado
      from orc o where o.chave is null group by 1, 2
  ),
  -- Filtrado por meio de pagamento, não há orçado (o orçamento não é por conta).
  base as (
    select m.mes, l.chave, l.nome, l.destino, l.bloco, l.bloco_ordem, l.ordem,
           case when p_conta_id is null then coalesce(o.orcado, 0) end as orcado,
           case when m.tem_dados then coalesce(r.valor, 0) end as realizado
      from meses m
     cross join linhas l
      left join orc o on o.competencia = m.mes and o.chave = l.chave
      left join reg r on r.competencia = m.mes and r.chave = l.chave
  ),
  blocos as (
    select b.mes, b.bloco, b.bloco_ordem, min(b.destino) as destino,
           sum(b.orcado) + coalesce(max(g.orcado), 0) as orcado,
           sum(b.realizado) as realizado
      from base b
      left join orc_grupo g on g.competencia = b.mes and g.bloco_ordem = b.bloco_ordem
     group by b.mes, b.bloco, b.bloco_ordem
  ),
  resgates as (
    select m.mes,
           case when p_conta_id is null then 0 end as orcado,
           case when m.tem_dados then coalesce(r.valor, 0) end as realizado
      from meses m
      left join reg r on r.competencia = m.mes and r.chave = 'resgates_reserva'
  ),
  saldo_mes as (
    select b.mes,
           sum(case b.destino when 'receita' then b.orcado else -b.orcado end) as orcado,
           sum(case b.destino when 'receita' then b.realizado else -b.realizado end) as realizado
      from blocos b
     group by b.mes
  ),
  mensal as (
    select b.mes, 'linha' as tipo, b.chave, b.bloco, b.bloco_ordem * 10 as posicao,
           b.nome, b.ordem, b.destino, b.orcado, b.realizado
      from base b
    union all
    select b.mes, 'bloco', 'b' || b.bloco_ordem, b.bloco, b.bloco_ordem * 10,
           b.bloco, -1, b.destino, b.orcado, b.realizado
      from blocos b
    union all
    select b.mes, 'total', 'investido_gasto', null, 70, 'Investido + gasto', 0, 'investido_gasto',
           sum(b.orcado), sum(b.realizado)
      from blocos b
     where b.destino <> 'receita'
     group by b.mes
    union all
    select s.mes, 'total', 'saldo_mes', null, 80, 'Saldo do mês', 0, 'saldo', s.orcado, s.realizado
      from saldo_mes s
    union all
    select r.mes, 'total', 'resgates_reserva', null, 85, 'Resgates da reserva', 0, 'resgates_reserva',
           r.orcado, r.realizado
      from resgates r
    union all
    select s.mes, 'total', 'saldo_total', null, 90, 'Saldo total', 0, 'saldo',
           s.orcado + r.orcado, s.realizado + r.realizado
      from saldo_mes s
      join resgates r on r.mes = s.mes
  ),
  -- Base da análise vertical: os ganhos do mês de todas as contas, mesmo com filtro
  -- (o que passou por um cartão, como fatia da renda).
  ganhos as (
    select m.mes, sum(r.valor) filter (where m.tem_dados) as ganhos
      from meses m
      join resultados_registros(make_date(p_ano - 1, 1, 1), make_date(p_ano, 12, 1)) r on r.competencia = m.mes
      join linhas l on l.chave = r.chave and l.destino = 'receita'
     group by m.mes
  ),
  do_ano as (
    select m.*, a.realizado as anterior, g.ganhos
      from mensal m
      left join mensal a on a.chave = m.chave and a.mes = (m.mes - interval '1 month')::date
      left join ganhos g on g.mes = m.mes
     where m.mes >= make_date(p_ano, 1, 1)
  ),
  -- Meses do ano com realizado: definem o período do total e o mesmo período do ano anterior.
  -- Meses futuros entram com o que já está lançado neles (parcelas, contas já
  -- registradas), mas não no total; num ano que ainda não começou, o total soma o previsto.
  periodo as (
    select mes from meses
     where tem_dados and mes >= make_date(p_ano, 1, 1)
       and (not futuro
            or not exists (select 1 from meses m2
                            where m2.tem_dados and not m2.futuro and m2.mes >= make_date(p_ano, 1, 1)))
  ),
  total as (
    select m.chave,
           sum(m.orcado) filter (where m.mes in (select mes from periodo)) as orcado,
           sum(m.realizado) filter (where m.mes in (select mes from periodo)) as realizado,
           case when (select count(*) from periodo) > 0
                 and (select bool_and(mm.tem_dados) from meses mm
                       where mm.mes in (select (p.mes - interval '1 year')::date from periodo p))
                then sum(m.realizado) filter (where m.mes in (select (p.mes - interval '1 year')::date from periodo p))
           end as anterior
      from mensal m
     group by m.chave
  )
  select d.mes, d.tipo, d.chave, d.bloco, d.posicao, d.nome, d.ordem,
         case d.destino
           when 'receita' then 1 when 'investimentos' then 1 when 'metas' then 1 when 'saldo' then 1
           when 'gasto_do_mes' then -1
           else 0
         end,
         d.orcado, d.realizado, d.anterior, d.ganhos
    from do_ano d
  union all
  select null, d.tipo, d.chave, d.bloco, d.posicao, d.nome, d.ordem,
         case d.destino
           when 'receita' then 1 when 'investimentos' then 1 when 'metas' then 1 when 'saldo' then 1
           when 'gasto_do_mes' then -1
           else 0
         end,
         t.orcado, t.realizado, t.anterior,
         (select sum(g.ganhos) from ganhos g where g.mes in (select mes from periodo))
    from (select distinct on (chave) * from do_ano order by chave, mes desc) d
    join total t on t.chave = d.chave
   order by 1 nulls last, 5, 7, 6;
$function$;

-- Itens de cada linha do demonstrativo, mês a mês, com as mesmas regras de
-- resultados_registros (só lançamentos; aportes e resgates não têm item).
create function public.resultados_itens(p_ano int, p_conta_id bigint default null)
returns table (competencia date, chave text, item text, valor numeric)
language sql
stable
security invoker
set search_path = public
as $$
  select r.competencia, r.chave, coalesce(i.nome, 'Sem item'), sum(r.valor)
    from resultados_registros(make_date(p_ano, 1, 1), make_date(p_ano, 12, 1), p_conta_id) r
    join lancamento l on l.id = r.id
    left join item i on i.id = l.item_id
   where r.origem = 'lancamento'
   group by 1, 2, 3
   order by 1, 2, 3;
$$;

revoke execute on function public.resultados_ano(int, bigint) from public, anon;
grant execute on function public.resultados_ano(int, bigint) to authenticated;
revoke execute on function public.resultados_itens(int, bigint) from public, anon;
grant execute on function public.resultados_itens(int, bigint) to authenticated;
