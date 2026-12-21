-- Meses que têm registro, para o filtro de meses de Lançamentos.
--
-- Uma linha por competência, com quantos lançamentos (pendentes inclusive, como a
-- lista mostra) e quantas transferências há nela. A tela monta os anos a partir daqui:
-- 2027 e os anos retroativos aparecem sozinhos quando tiverem lançamento.
create view public.v_mes_lancamento
with (security_invoker = true)
as
select
  m.competencia,
  sum(m.lancamentos)::int    as lancamentos,
  sum(m.transferencias)::int as transferencias
from (
  select competencia, count(*) as lancamentos, 0 as transferencias
    from public.lancamento group by competencia
  union all
  select competencia, 0, count(*)
    from public.transferencia group by competencia
) m
group by m.competencia;

revoke all on public.v_mes_lancamento from anon;
grant select on public.v_mes_lancamento to authenticated;
