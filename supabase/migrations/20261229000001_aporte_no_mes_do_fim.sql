-- Projetos: o mês do término também recebe aporte (o dinheiro do aniversário de
-- setembro ainda é separado em setembro), só que sem render. Com N aportes do mês
-- atual (ou do início) até o mês do fim, inclusive, o aporte A sai de
--   alvo - gasto = saldo·(1+r)^(m0+N-1) + A·((1+r)^N - 1)/r
-- (o aporte do mês k rende até o mês do fim; o do próprio mês do fim, nada).
-- meses_restantes passa a contar o mês do fim. A projeção dos próximos 12 meses e a
-- sugestão do Orçamento também incluem o mês do fim.

CREATE OR REPLACE FUNCTION public.projetos_situacao(p_em date DEFAULT CURRENT_DATE)
 RETURNS TABLE(projeto_id bigint, nome text, status text, bolso_id bigint, conta_na_poupanca boolean, valor_alvo numeric, inicio date, fim date, pct_cdi numeric, saldo_inicial numeric, saldo_inicial_em date, saldo numeric, aportado numeric, rendimento numeric, gasto numeric, gasto_com_projeto numeric, falta numeric, taxa_mensal numeric, meses_restantes integer, aporte_necessario numeric, horizonte text)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  with base as (
    select p.*, b.id as bolso_id, b.conta_na_poupanca,
           cdi_mensal_projetado() / 100 * p.pct_cdi as r,
           date_trunc('month', p_em)::date as mes
      from projeto p
      join bolso b on b.projeto_id = p.id
  ),
  mov as (
    select b.id,
           sum(case t.tipo when 'resgate' then -t.valor else t.valor end) as liquido,
           sum(case t.tipo when 'resgate' then -t.valor else t.valor end * fator_cdi(t.data, p_em, b.pct_cdi)) as corrigido
      from base b
      join transferencia t on t.bolso_id = b.bolso_id
     where t.tipo in ('aporte', 'resgate') and t.data <= p_em
       and depois_do_saldo(t.data, t.criado_em, b.saldo_inicial_em, b.saldo_definido_em)
     group by b.id
  ),
  gas as (
    select b.id,
           sum(l.valor) as gasto,
           sum(l.valor) filter (where l.pago_com_projeto) as gasto_com_projeto,
           sum(l.valor) filter (where l.pago_com_projeto and l.data <= p_em
             and depois_do_saldo(l.data, l.criado_em, b.saldo_inicial_em, b.saldo_definido_em)) as desde_base,
           sum(l.valor * fator_cdi(l.data, p_em, b.pct_cdi)) filter (where l.pago_com_projeto and l.data <= p_em
             and depois_do_saldo(l.data, l.criado_em, b.saldo_inicial_em, b.saldo_definido_em)) as desde_base_corrigido
      from base b
      join lancamento l on l.projeto_id = b.id
     where l.status = 'confirmado'
     group by b.id
  ),
  s as (
    select b.*,
           round(b.saldo_inicial * fator_cdi(b.saldo_inicial_em, p_em, b.pct_cdi)
                 + coalesce(m.corrigido, 0) - coalesce(g.desde_base_corrigido, 0), 2) as saldo_est,
           b.saldo_inicial + coalesce(m.liquido, 0) - coalesce(g.desde_base, 0) as aportado_liq,
           coalesce(g.gasto, 0) as gasto_total,
           coalesce(g.gasto_com_projeto, 0) as gasto_cp,
           greatest(b.mes, date_trunc('month', b.inicio)::date) as mes_aporte
      from base b
      left join mov m on m.id = b.id
      left join gas g on g.id = b.id
  ),
  c as (
    select s.*,
           greatest((extract(year from age(date_trunc('month', s.fim), s.mes_aporte)) * 12
                   + extract(month from age(date_trunc('month', s.fim), s.mes_aporte)))::int + 1, 0) as n,
           greatest((extract(year from age(s.mes_aporte, s.mes)) * 12
                   + extract(month from age(s.mes_aporte, s.mes)))::int, 0) as m0,
           (extract(year from age(date_trunc('month', s.fim), s.mes)) * 12
          + extract(month from age(date_trunc('month', s.fim), s.mes)))::int as ate_fim
      from s
  )
  select
    c.id, c.nome, c.status, c.bolso_id, c.conta_na_poupanca, c.valor_alvo, c.inicio, c.fim, c.pct_cdi,
    c.saldo_inicial, c.saldo_inicial_em,
    c.saldo_est,
    round(c.aportado_liq, 2),
    round(c.saldo_est - c.aportado_liq, 2),
    c.gasto_total,
    c.gasto_cp,
    greatest(round(c.valor_alvo - c.saldo_est - c.gasto_total, 2), 0),
    round(c.r, 6),
    c.n,
    round(case
      when c.status <> 'ativo' then 0
      when c.n <= 1 then greatest(c.valor_alvo - c.gasto_total - c.saldo_est * power(1 + c.r, c.m0), 0)
      when c.r = 0 then greatest((c.valor_alvo - c.gasto_total - c.saldo_est) / c.n, 0)
      else greatest((c.valor_alvo - c.gasto_total - c.saldo_est * power(1 + c.r, c.m0 + c.n - 1)) * c.r
                    / (power(1 + c.r, c.n) - 1), 0)
    end, 2),
    case when c.ate_fim <= 12 then 'curto' when c.ate_fim <= 36 then 'medio' else 'longo' end
  from c
  order by c.status <> 'ativo', c.fim, c.nome;
$function$;

CREATE OR REPLACE FUNCTION public.projecao_projetos(p_de date DEFAULT CURRENT_DATE, p_meses integer DEFAULT 12)
 RETURNS TABLE(projeto_id bigint, nome text, horizonte text, competencia date, aporte numeric)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select s.projeto_id, s.nome, s.horizonte, g.m,
         case when g.m >= greatest(date_trunc('month', current_date), date_trunc('month', s.inicio))
               and g.m <= date_trunc('month', s.fim)
              then s.aporte_necessario else 0 end
    from projetos_situacao() s
    cross join (select d::date as m
                  from generate_series(date_trunc('month', p_de),
                                       date_trunc('month', p_de) + (p_meses - 1) * interval '1 month',
                                       interval '1 month') d) g
   where s.status = 'ativo'
   order by s.fim, s.nome, g.m;
$function$;

CREATE OR REPLACE FUNCTION public.orcamento_detalhe(p_linha_id bigint, p_competencia date DEFAULT NULL::date, p_cenario_id bigint DEFAULT NULL::bigint)
 RETURNS TABLE(tipo text, ref_id bigint, nome text, ordem integer, orcado numeric, realizado numeric, sugerido numeric)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  with ctx as (
    select o.* from orcamento o
     where (p_competencia is not null and o.competencia = p_competencia)
        or (p_cenario_id is not null and o.cenario_id = p_cenario_id)
  ),
  lanc as (
    select l.* from lancamento l
     where l.competencia = p_competencia and l.status = 'confirmado' and not l.pago_com_projeto
  ),
  sug as (
    select s.bolso_id,
           case when p_competencia is null then s.aporte_necessario
                when date_trunc('month', p_competencia) >= greatest(date_trunc('month', current_date), date_trunc('month', s.inicio))
                 and date_trunc('month', p_competencia) <= date_trunc('month', s.fim) then s.aporte_necessario
                else 0 end as valor
      from projetos_situacao() s
     where s.status = 'ativo'
  ),
  partes as (
    select 'item'::text as tipo, i.id as ref_id, i.nome, 1 as ordem,
           (select sum(valor) from ctx where ctx.item_id = i.id) as orcado,
           (select sum(valor) from lanc where lanc.item_id = i.id) as realizado,
           null::numeric as sugerido,
           i.ativo
      from item i
     where i.categoria_id = p_linha_id
    union all
    select 'bolso', b.id, b.nome, 2,
           (select sum(valor) from ctx where ctx.bolso_id = b.id),
           case when p_competencia is null then null else
             (select sum(case t.tipo when 'resgate' then -t.valor else t.valor end)
                from transferencia t
               where t.bolso_id = b.id and t.competencia = p_competencia
                 and t.tipo in ('aporte', 'resgate', 'amortizacao')) end,
           (select valor from sug where sug.bolso_id = b.id),
           coalesce((select p.status = 'ativo' from projeto p where p.id = b.projeto_id), true)
      from bolso b
      join v_linha_bolso lb on lb.bolso_id = b.id
     where lb.linha_id = p_linha_id
    union all
    select 'categoria', c.id, c.nome, 3,
           (select sum(o.valor) from ctx o left join item i on i.id = o.item_id
             where o.categoria_id = c.id or i.categoria_id = c.id),
           (select sum(valor) from lanc where lanc.categoria_id = c.id),
           null::numeric,
           c.ativa
      from categoria c
     where c.pai_id = p_linha_id and c.destino in ('investimentos', 'metas')
    union all
    select 'outros', null::bigint,
           case (select destino from categoria where id = p_linha_id)
             when 'receita' then 'Outras fontes'
             when 'investimentos' then 'Outros'
             when 'metas' then 'Outros'
             else 'Outros gastos' end,
           4,
           (select sum(valor) from ctx where ctx.categoria_id = p_linha_id),
           (select sum(valor) from lanc where lanc.categoria_id = p_linha_id and lanc.item_id is null),
           null::numeric,
           true
  )
  select tipo, ref_id, nome, ordem, coalesce(orcado, 0),
         case when p_competencia is null then null else coalesce(realizado, 0) end,
         sugerido
    from partes
   where ativo or orcado is not null or realizado is not null
   order by ordem, case when tipo = 'bolso' then ref_id end, coalesce(realizado, 0) + coalesce(orcado, 0) desc, nome;
$function$;

revoke execute on function public.projetos_situacao(date) from public, anon;
grant execute on function public.projetos_situacao(date) to authenticated;
revoke execute on function public.projecao_projetos(date, int) from public, anon;
grant execute on function public.projecao_projetos(date, int) to authenticated;
revoke execute on function public.orcamento_detalhe(bigint, date, bigint) from public, anon;
grant execute on function public.orcamento_detalhe(bigint, date, bigint) to authenticated;
