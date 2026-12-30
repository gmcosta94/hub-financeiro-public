-- Resultados: os lançamentos por trás do valor de um item (linha aberta de uma
-- categoria) num mês, ou no período. O item é identificado pelo nome, do mesmo
-- jeito que resultados_itens() agrupa: coalesce(item.nome, 'Sem item').

create or replace function resultados_detalhe_item(
  p_chave text,
  p_item text,
  p_inicio date,
  p_fim date,
  p_conta_id bigint default null
)
returns table (origem text, id bigint, competencia date, data date, descricao text, detalhe text, conta text, valor numeric)
language sql
stable
set search_path = public
as $$
  select r.origem, r.id, r.competencia, r.data, r.descricao, r.detalhe, r.conta, r.valor
    from resultados_registros(p_inicio, p_fim, p_conta_id) r
    join lancamento l on l.id = r.id
    left join item i on i.id = l.item_id
   where r.origem = 'lancamento'
     and r.chave = p_chave
     and coalesce(i.nome, 'Sem item') = p_item
   order by r.data desc, r.id desc;
$$;

revoke all on function resultados_detalhe_item(text, text, date, date, bigint) from public, anon;
grant execute on function resultados_detalhe_item(text, text, date, date, bigint) to authenticated;
