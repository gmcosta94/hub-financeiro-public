-- Ficha do ativo: o que o banco sabe de um ativo (posição, lançamentos, cotações) e
-- a troca de carteira e de bloco dele num passo só. Um ativo está sempre numa carteira.

-- 1. Tudo de um ativo, para a ficha que abre ao tocar nele -----------------------------
-- Lançamentos juntam as negociações e proventos anteriores à posição de partida
-- (historico_investimento, pelo ticker) e as movimentações do app (movimentacao).
-- Os totais não contam a posição de partida, que já é a soma do histórico.
create function public.ativo_detalhe(p_ativo_id bigint)
returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
  with a as (
    select x.id, x.ticker, x.nome, x.grupo, x.moeda, x.bolso_id, x.bloco_id, x.peso_no_bloco, x.ativo,
           b.nome as bolso, b.tipo as bolso_tipo, k.nome as bloco
      from ativo x
      join bolso b on b.id = x.bolso_id
      left join bloco k on k.id = x.bloco_id
     where x.id = p_ativo_id
  ),
  lanc as (
    select h.data, h.tipo, h.quantidade, h.valor_brl, h.valor_moeda, 'historico'::text as origem
      from historico_investimento h join a on a.ticker = h.ticker
    union all
    select m.data, m.tipo, m.quantidade, m.valor_brl, null::numeric, m.origem
      from movimentacao m
     where m.ativo_id = p_ativo_id
  ),
  pos as (
    select p.quantidade, p.custo_brl, p.preco, p.preco_em, p.cambio, p.valor_brl
      from posicao_carteira() p
     where p.ativo_id = p_ativo_id
  )
  select jsonb_build_object(
    'ativo', (select to_jsonb(a) from a),
    'posicao', (select to_jsonb(pos) from pos),
    'totais', jsonb_build_object(
      'comprado',  coalesce((select sum(valor_brl) from lanc where tipo = 'compra'), 0),
      'vendido',   coalesce((select sum(valor_brl) from lanc where tipo = 'venda'), 0),
      'proventos', coalesce((select sum(valor_brl) from lanc where tipo = 'provento'), 0),
      'proventos_12m', coalesce((select sum(valor_brl) from lanc
                                  where tipo = 'provento' and data > current_date - interval '12 months'), 0),
      'primeira_compra', (select min(data) from lanc where tipo in ('compra', 'posicao_inicial'))
    ),
    'lancamentos', coalesce((select jsonb_agg(to_jsonb(l) order by l.data desc, l.tipo) from lanc l), '[]'::jsonb),
    'cotacoes', coalesce((select jsonb_agg(jsonb_build_object('data', c.data, 'preco', c.preco, 'fonte', c.fonte)
                                           order by c.data desc)
                            from cotacao c where c.ativo_id = p_ativo_id), '[]'::jsonb)
  )
  where exists (select 1 from a);
$$;

comment on function public.ativo_detalhe(bigint) is
  'Ficha do ativo: dados, posição de hoje, totais (comprado, vendido, proventos), lançamentos (histórico do MyProfit e movimentações) e cotações.';

-- 2. Carteira e bloco de um ativo -----------------------------------------------------
-- Mudar de carteira passa por mover_ativo (leva o histórico do ticker, sai do bloco).
-- O bloco precisa ser da carteira de destino; entrando num bloco novo, o peso no bloco
-- começa em zero (define-se em "Editar metas").
create function public.alocar_ativo(p_ativo_id bigint, p_bolso_id bigint, p_bloco_id bigint default null)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_tipo text := (select tipo from bolso where id = p_bolso_id);
begin
  if v_tipo is null or v_tipo not in ('carteira_principal', 'carteira_satelite') then
    raise exception 'Escolha a carteira principal ou uma satélite.';
  end if;
  if p_bloco_id is not null and not exists (select 1 from bloco where id = p_bloco_id and bolso_id = p_bolso_id) then
    raise exception 'O bloco não é dessa carteira.';
  end if;
  perform mover_ativo(p_ativo_id, p_bolso_id);
  update ativo
     set bloco_id = p_bloco_id,
         peso_no_bloco = case when p_bloco_id is null then null
                              when bloco_id is not distinct from p_bloco_id then peso_no_bloco
                              else 0 end
   where id = p_ativo_id;
end;
$$;

comment on function public.alocar_ativo(bigint, bigint, bigint) is
  'Põe o ativo numa carteira (principal ou satélite) e, se for o caso, num bloco dela.';

revoke execute on function public.ativo_detalhe(bigint) from public, anon;
revoke execute on function public.alocar_ativo(bigint, bigint, bigint) from public, anon;
grant execute on function public.ativo_detalhe(bigint) to authenticated;
grant execute on function public.alocar_ativo(bigint, bigint, bigint) to authenticated;
