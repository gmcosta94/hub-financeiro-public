-- Ordem dos Resultados num lugar só, para as outras telas usarem.
--
-- Até aqui o bloco de cada categoria (Ganhos, Poupança, Metas, Custo de Vida, Fora)
-- e a ordem dos blocos só existiam dentro de resultados_linhas(). Cadastros listava
-- as categorias pela coluna ordem, que só vale dentro do grupo, e a lista saía
-- misturada. Agora v_categoria_bloco é a definição, resultados_linhas() lê dela e
-- v_item traz o bloco e a ordem para a tela de itens agrupar por categoria.

-- 1. Bloco e posição de cada categoria (grupos inclusive) ----------------------------
-- bloco_ordem segue os Resultados: 1 Ganhos, 3 Poupança e Investimentos, 4 Metas,
-- 5 Custo de Vida, 6 Fora do Custo de Vida. Descontos não entram nos Resultados e
-- ficam por último (7). Dentro do bloco, a coluna ordem.
create view public.v_categoria_bloco
with (security_invoker = true)
as
select
  c.id,
  c.pai_id,
  c.nome,
  c.natureza,
  c.destino,
  c.custo_de_vida,
  c.ordem,
  c.ativa,
  case c.destino
    when 'receita'       then 'Ganhos'
    when 'investimentos' then 'Poupança e Investimentos'
    when 'metas'         then 'Metas'
    when 'desconto'      then 'Descontos'
    else case when c.custo_de_vida then 'Custo de Vida' else 'Fora do Custo de Vida' end
  end as bloco,
  case c.destino
    when 'receita'       then 1
    when 'investimentos' then 3
    when 'metas'         then 4
    when 'desconto'      then 7
    else case when c.custo_de_vida then 5 else 6 end
  end as bloco_ordem
from public.categoria c;

revoke all on public.v_categoria_bloco from anon;
grant select on public.v_categoria_bloco to authenticated;

-- 2. resultados_linhas() passa a ler o bloco da view (mesmo resultado de antes) ------
create or replace function public.resultados_linhas()
returns table (chave text, nome text, destino text, bloco text, bloco_ordem int, ordem int)
language sql
stable
security invoker
set search_path = public
as $$
  select 'l' || c.id, c.nome, c.destino, c.bloco, c.bloco_ordem, c.ordem
    from v_categoria_bloco c
   where c.pai_id is not null and c.destino not in ('investimentos', 'metas', 'desconto')
  union all
  -- Lançado direto no grupo (sem categoria): "Outros", depois dos bolsos.
  select 'c' || c.id, case when c.pai_id is null then 'Outros' else c.nome end, c.destino,
         c.bloco, c.bloco_ordem,
         case when c.pai_id is null then 100000 else c.ordem end
    from v_categoria_bloco c
   where c.destino in ('investimentos', 'metas')
  union all
  select 'k' || b.id, b.nome, case when b.conta_na_poupanca then 'investimentos' else 'metas' end,
         case when b.conta_na_poupanca then 'Poupança e Investimentos' else 'Metas' end,
         case when b.conta_na_poupanca then 3 else 4 end,
         10000 + b.id::int
    from bolso b;
$$;

-- 3. Item com o bloco e a ordem da categoria (colunas novas no fim) ------------------
create or replace view public.v_item
with (security_invoker = true)
as
select
  i.id,
  i.nome,
  i.nome_norm,
  i.categoria_id,
  c.nome as categoria,
  c.natureza,
  i.usos,
  i.ativo,
  (select count(*) from public.lancamento l where l.item_id = i.id) as lancamentos,
  c.bloco,
  c.bloco_ordem,
  c.ordem as categoria_ordem
from public.item i
join public.v_categoria_bloco c on c.id = i.categoria_id;
