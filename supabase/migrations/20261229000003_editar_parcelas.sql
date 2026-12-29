-- Editar as parcelas de um lançamento: ao revisar o que veio do atalho (que não traz
-- o parcelamento) ou ao editar uma compra parcelada.
--
-- editar_parcelas grava os campos como editar_lancamento (confirma o pendente e
-- ensina a regra do texto) e então:
--   - lançamento à vista + N > 1: vira a parcela 1 de uma compra_parcelada nova, e as
--     parcelas 2..N são criadas nos meses seguintes;
--   - compra já parcelada: as outras parcelas acompanham categoria, item, conta,
--     observação e projeto; mudando N ou o total, o valor é redistribuído (o último
--     absorve os centavos), sobram ou faltam parcelas no fim;
--   - N = 1 numa compra parcelada: volta a ser um lançamento à vista com o total.
-- Parcelas já conferidas com a fatura (conciliado) ficam como estão.

create function public.editar_parcelas(
  p_id                bigint,
  p_n_parcelas        int,
  p_valor_total       numeric,
  p_categoria_id      bigint,
  p_descricao         text,
  p_conta_id          bigint,
  p_data              date,
  p_competencia       date default null,
  p_observacao        text default null,
  p_projeto_id        bigint default null,
  p_pago_com_projeto  boolean default null
)
returns void
language plpgsql
set search_path = public
as $$
declare
  v_antes     lancamento%rowtype;
  v_l         lancamento%rowtype;
  v_c         compra_parcelada%rowtype;
  v_primeira  date;
  v_travado   numeric;
  v_livres    int;
  v_parcela   numeric(14,2);
  v_ultima    int;
  v_nova      boolean := false;
begin
  if p_n_parcelas is null or p_n_parcelas < 1 or p_n_parcelas > 48 then
    raise exception 'Número de parcelas inválido: %', p_n_parcelas;
  end if;
  if p_valor_total is null or p_valor_total <= 0 then
    raise exception 'Compra parcelada precisa de valor positivo';
  end if;

  select * into v_antes from lancamento where id = p_id;
  if not found then
    raise exception 'Lançamento % não encontrado', p_id;
  end if;
  if v_antes.parcela_numero is not null and p_n_parcelas < v_antes.parcela_numero then
    raise exception 'Esta é a parcela %: a compra não pode ter menos parcelas que isso.', v_antes.parcela_numero;
  end if;

  -- Campos do lançamento (e o aprendizado da regra), com um valor provisório.
  perform editar_lancamento(p_id, round(p_valor_total / p_n_parcelas, 2), p_categoria_id, p_descricao,
                            p_conta_id, p_data, p_competencia, p_observacao, p_projeto_id, p_pago_com_projeto);
  select * into v_l from lancamento where id = p_id;

  -- À vista continua à vista.
  if v_l.compra_parcelada_id is null and p_n_parcelas = 1 then
    update lancamento set valor = p_valor_total where id = p_id;
    return;
  end if;

  -- Compra parcelada que volta a ser à vista.
  if v_l.compra_parcelada_id is not null and p_n_parcelas = 1 then
    if exists (select 1 from lancamento
                where compra_parcelada_id = v_l.compra_parcelada_id and id <> p_id and conciliado) then
      raise exception 'Outras parcelas já foram conferidas com a fatura: apague só as que faltam.';
    end if;
    delete from lancamento where compra_parcelada_id = v_l.compra_parcelada_id and id <> p_id;
    update lancamento
       set valor = p_valor_total, compra_parcelada_id = null, parcela_numero = null
     where id = p_id;
    delete from compra_parcelada where id = v_l.compra_parcelada_id;
    return;
  end if;

  -- À vista que vira parcela 1 de uma compra nova.
  if v_l.compra_parcelada_id is null then
    insert into compra_parcelada (descricao, item_id, categoria_id, conta_id, valor_total,
                                  n_parcelas, data_compra, primeira_competencia)
    values (coalesce((select nome from item where id = v_l.item_id), v_l.descricao_original, 'Compra parcelada'),
            v_l.item_id, v_l.categoria_id, v_l.conta_id, p_valor_total, p_n_parcelas, v_l.data, v_l.competencia)
    returning * into v_c;
    v_nova := true;
    update lancamento set compra_parcelada_id = v_c.id, parcela_numero = 1 where id = p_id;
    select * into v_l from lancamento where id = p_id;
  else
    select * into v_c from compra_parcelada where id = v_l.compra_parcelada_id;
  end if;

  v_primeira := (v_l.competencia - (v_l.parcela_numero - 1) * interval '1 month')::date;

  if exists (select 1 from lancamento
              where compra_parcelada_id = v_c.id and id <> p_id and conciliado
                and parcela_numero > p_n_parcelas) then
    raise exception 'Parcelas depois da % já foram conferidas com a fatura.', p_n_parcelas;
  end if;

  delete from lancamento
   where compra_parcelada_id = v_c.id and id <> p_id and not conciliado and parcela_numero > p_n_parcelas;

  -- As outras parcelas acompanham o que foi editado (menos as já conferidas).
  update lancamento s
     set categoria_id     = v_l.categoria_id,
         item_id          = v_l.item_id,
         conta_id         = v_l.conta_id,
         observacao       = v_l.observacao,
         projeto_id       = v_l.projeto_id,
         pago_com_projeto = v_l.pago_com_projeto,
         competencia      = (v_primeira + (s.parcela_numero - 1) * interval '1 month')::date,
         fatura_id        = fatura_de(v_l.conta_id, (v_primeira + (s.parcela_numero - 1) * interval '1 month')::date)
   where s.compra_parcelada_id = v_c.id and s.id <> p_id and not s.conciliado;

  -- Parcelas que faltam depois desta (valor provisório; acertado abaixo).
  insert into lancamento (data, competencia, valor, conta_id, fatura_id, categoria_id, item_id,
                          descricao_original, origem_input, status,
                          compra_parcelada_id, parcela_numero, observacao,
                          projeto_id, pago_com_projeto)
  select (v_primeira + (k - 1) * interval '1 month')::date,
         (v_primeira + (k - 1) * interval '1 month')::date,
         v_l.valor,
         v_l.conta_id, fatura_de(v_l.conta_id, (v_primeira + (k - 1) * interval '1 month')::date),
         v_l.categoria_id, v_l.item_id, v_l.descricao_original, 'parcela', 'confirmado',
         v_c.id, k, v_l.observacao, v_l.projeto_id, v_l.pago_com_projeto
    from generate_series(v_l.parcela_numero + 1, p_n_parcelas) k
   where not exists (select 1 from lancamento where compra_parcelada_id = v_c.id and parcela_numero = k);

  -- Valores: sem mudar número de parcelas nem total, cada parcela fica como estava.
  if not v_nova and v_c.n_parcelas = p_n_parcelas and v_c.valor_total = p_valor_total then
    update lancamento set valor = v_antes.valor where id = p_id;
  else
    select coalesce(sum(valor), 0) into v_travado
      from lancamento where compra_parcelada_id = v_c.id and id <> p_id and conciliado;
    select count(*), max(parcela_numero) into v_livres, v_ultima
      from lancamento where compra_parcelada_id = v_c.id and (id = p_id or not conciliado);
    if p_valor_total - v_travado <= 0 then
      raise exception 'O total é menor que as parcelas já conferidas com a fatura (%).', v_travado;
    end if;
    v_parcela := round((p_valor_total - v_travado) / v_livres, 2);
    update lancamento
       set valor = case when parcela_numero = v_ultima
                        then p_valor_total - v_travado - v_parcela * (v_livres - 1)
                        else v_parcela end
     where compra_parcelada_id = v_c.id and (id = p_id or not conciliado);
  end if;

  update compra_parcelada
     set n_parcelas           = p_n_parcelas,
         valor_total          = p_valor_total,
         categoria_id         = v_l.categoria_id,
         item_id              = v_l.item_id,
         conta_id             = v_l.conta_id,
         primeira_competencia = v_primeira
   where id = v_c.id;
end;
$$;

revoke execute on function public.editar_parcelas(bigint, int, numeric, bigint, text, bigint, date, date, text, bigint, boolean) from public, anon;
grant execute on function public.editar_parcelas(bigint, int, numeric, bigint, text, bigint, date, date, text, bigint, boolean) to authenticated;
