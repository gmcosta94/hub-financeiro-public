-- Resultados: Poupança e Metas abertas em linhas, resgates da reserva à parte e o
-- detalhe de cada número.
--
-- O que muda na tela Resultados (resultados_ano):
--   * sem Descontos e sem Renda líquida;
--   * Poupança e Investimentos e Metas deixam de ser uma linha só: abrem nas
--     categorias do grupo (o seguro de vida, por exemplo) e em cada bolso
--     (aportes − resgates do mês);
--   * resgates da Reserva de Emergência saem da Poupança: aplicar e resgatar no
--     mesmo mês aparecem os dois, o aporte na linha da reserva e o resgate na linha
--     "Resgates da reserva", depois do "Saldo do mês";
--   * por último, o "Saldo total" = saldo do mês + resgates da reserva.
-- resultado_mes (Orçamento e Painéis) fica como está.
--
-- Chave de cada linha:  l<categoria>  categoria de ganho ou gasto
--                       c<categoria>  categoria (ou o próprio grupo) de Poupança e Metas
--                       k<bolso>      aportes e resgates de um bolso
--                       b<n>          bloco (1 Ganhos, 3 Poupança, 4 Metas, 5 Custo de
--                                     Vida, 6 Fora do Custo de Vida)
--                       resgates_reserva, investido_gasto, saldo_mes, saldo_total

-- 1. Linhas do demonstrativo --------------------------------------------------------
create function public.resultados_linhas()
returns table (chave text, nome text, destino text, bloco text, bloco_ordem int, ordem int)
language sql
stable
security invoker
set search_path = public
as $$
  select 'l' || c.id, c.nome, c.destino,
         case when c.destino = 'receita' then 'Ganhos'
              when c.custo_de_vida then 'Custo de Vida' else 'Fora do Custo de Vida' end,
         case when c.destino = 'receita' then 1 when c.custo_de_vida then 5 else 6 end,
         c.ordem
    from categoria c
   where c.pai_id is not null and c.destino not in ('investimentos', 'metas', 'desconto')
  union all
  -- Lançado direto no grupo (sem categoria): "Outros", depois dos bolsos.
  select 'c' || c.id, case when c.pai_id is null then 'Outros' else c.nome end, c.destino,
         case c.destino when 'investimentos' then 'Poupança e Investimentos' else 'Metas' end,
         case c.destino when 'investimentos' then 3 else 4 end,
         case when c.pai_id is null then 100000 else c.ordem end
    from categoria c
   where c.destino in ('investimentos', 'metas')
  union all
  select 'k' || b.id, b.nome, case when b.conta_na_poupanca then 'investimentos' else 'metas' end,
         case when b.conta_na_poupanca then 'Poupança e Investimentos' else 'Metas' end,
         case when b.conta_na_poupanca then 3 else 4 end,
         10000 + b.id::int
    from bolso b;
$$;

-- 2. Cada registro que entra no realizado, com a linha onde entra ------------------
-- Lançamentos confirmados (sem os pagos com o dinheiro de um projeto) e aportes,
-- resgates e amortizações. valor: como soma na linha (resgate de bolso negativo; o
-- resgate da reserva positivo, porque é a linha do dinheiro que voltou).
-- Com p_conta_id: só o que passou por essa conta.
create function public.resultados_registros(p_inicio date, p_fim date, p_conta_id bigint default null)
returns table (
  competencia date,
  chave       text,
  origem      text,
  id          bigint,
  data        date,
  descricao   text,
  detalhe     text,
  conta       text,
  valor       numeric
)
language sql
stable
security invoker
set search_path = public
as $$
  select l.competencia,
         case when c.destino in ('investimentos', 'metas') then 'c' else 'l' end || c.id,
         'lancamento', l.id, l.data,
         coalesce(l.observacao, l.item, l.descricao_original),
         c.nome, l.conta, l.valor
    from v_lancamento l
    join categoria c on c.id = l.categoria_id
   where l.competencia between p_inicio and p_fim
     and l.status = 'confirmado' and not l.pago_com_projeto
     and c.destino <> 'desconto'
     and (p_conta_id is null or l.conta_id = p_conta_id)
  union all
  select t.competencia,
         case when b.tipo = 'reserva' and t.tipo = 'resgate' then 'resgates_reserva' else 'k' || b.id end,
         'transferencia', t.id, t.data,
         b.nome,
         case t.tipo when 'aporte' then 'Aporte' when 'resgate' then 'Resgate' else 'Amortização' end
           || coalesce(' · ' || t.descricao, ''),
         ct.nome,
         case when t.tipo = 'resgate' and b.tipo <> 'reserva' then -t.valor else t.valor end
    from transferencia t
    join bolso b on b.id = t.bolso_id
    left join conta ct on ct.id = coalesce(t.conta_origem_id, t.conta_destino_id)
   where t.competencia between p_inicio and p_fim
     and t.tipo in ('aporte', 'resgate', 'amortizacao')
     and (p_conta_id is null or p_conta_id in (t.conta_origem_id, t.conta_destino_id));
$$;

-- 3. O demonstrativo do ano ----------------------------------------------------------
-- Mesmo formato de antes (a tela não muda de contrato), com as linhas novas.
create or replace function public.resultados_ano(p_ano int, p_conta_id bigint default null)
returns table (
  competencia date,
  tipo        text,
  chave       text,
  bloco       text,
  posicao     int,
  nome        text,
  ordem       int,
  sentido     int,
  orcado      numeric,
  realizado   numeric,
  anterior    numeric,
  ganhos      numeric
)
language sql
stable
security invoker
set search_path = public
as $$
  with meses as (
    select g::date as mes,
           g::date <= date_trunc('month', current_date)::date
             and exists (select 1 from lancamento l where l.competencia = g::date) as tem_dados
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
  periodo as (
    select mes from meses where tem_dados and mes >= make_date(p_ano, 1, 1)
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
$$;

-- 4. O que está por trás de um número ------------------------------------------------
-- Os registros de uma linha (ou de um bloco inteiro) entre dois meses, como somam no
-- demonstrativo. A tela abre ao clicar no valor.
create function public.resultados_detalhe(
  p_chave    text,
  p_inicio   date,
  p_fim      date,
  p_conta_id bigint default null
)
returns table (
  origem      text,
  id          bigint,
  competencia date,
  data        date,
  descricao   text,
  detalhe     text,
  conta       text,
  valor       numeric
)
language sql
stable
security invoker
set search_path = public
as $$
  select r.origem, r.id, r.competencia, r.data, r.descricao, r.detalhe, r.conta, r.valor
    from resultados_registros(p_inicio, p_fim, p_conta_id) r
    left join resultados_linhas() l on l.chave = r.chave
   where r.chave = p_chave or 'b' || l.bloco_ordem = p_chave
   order by r.data desc, r.id desc;
$$;

revoke execute on function public.resultados_linhas()                              from public, anon;
revoke execute on function public.resultados_registros(date, date, bigint)         from public, anon;
revoke execute on function public.resultados_detalhe(text, date, date, bigint)     from public, anon;
grant execute on function public.resultados_linhas()                              to authenticated;
grant execute on function public.resultados_registros(date, date, bigint)         to authenticated;
grant execute on function public.resultados_detalhe(text, date, date, bigint)     to authenticated;
