-- Histórico de aportes e resgates de cada bolso, e edição deles pelo app.
--
-- Até aqui um aporte ou resgate só aparecia na lista do mês da data dele, em
-- Lançamentos, e só dava para apagar. Agora a reserva e cada projeto mostram o
-- histórico inteiro do bolso, e cada registro se edita (valor, data, sentido).

-- 1. Histórico -----------------------------------------------------------------------
-- conta_no_saldo: se o registro entra no saldo estimado do projeto (ou da reserva).
-- Os de antes do saldo de partida não entram, porque o saldo informado já os inclui
-- (mesma regra de projetos_situacao, pela depois_do_saldo). Bolso sem projeto: entra.
create view public.v_movimento_bolso
with (security_invoker = true)
as
select
  t.id,
  t.data,
  t.competencia,
  t.valor,
  t.tipo,
  t.bolso_id,
  b.nome as bolso,
  t.descricao,
  t.criado_em,
  coalesce(depois_do_saldo(t.data, t.criado_em, p.saldo_inicial_em, p.saldo_definido_em), true) as conta_no_saldo
from public.transferencia t
join public.bolso b on b.id = t.bolso_id
left join public.projeto p on p.id = b.projeto_id
where t.tipo in ('aporte', 'resgate');

revoke all on public.v_movimento_bolso from anon;
grant select on public.v_movimento_bolso to authenticated;

-- 2. Editar um aporte ou resgate -------------------------------------------------------
-- Muda valor, data (e a competência junto) e, se pedido, o sentido. A conta corrente
-- acompanha o sentido, como no guardar(): sai dela no aporte, entra nela no resgate.
create function public.editar_transferencia(
  p_id    bigint,
  p_valor numeric,
  p_data  date,
  p_tipo  text default null
)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_atual text;
  v_tipo  text;
begin
  select tipo into v_atual from transferencia where id = p_id;
  if not found then
    raise exception 'Registro % não encontrado', p_id;
  end if;
  if v_atual not in ('aporte', 'resgate') then
    raise exception 'Só aportes e resgates se editam por aqui';
  end if;
  v_tipo := coalesce(p_tipo, v_atual);
  if v_tipo not in ('aporte', 'resgate') then
    raise exception 'Tipo inválido: % (use aporte ou resgate)', v_tipo;
  end if;
  if p_valor is null or p_valor <= 0 then
    raise exception 'O valor precisa ser maior que zero';
  end if;
  if p_data is null then
    raise exception 'Informe a data';
  end if;

  -- Do lado direito, as colunas ainda têm o valor de antes do update.
  update transferencia
     set valor            = round(p_valor, 2),
         data             = p_data,
         competencia      = date_trunc('month', p_data)::date,
         tipo             = v_tipo,
         conta_origem_id  = case when v_tipo = 'aporte'  then coalesce(conta_origem_id, conta_destino_id) end,
         conta_destino_id = case when v_tipo = 'resgate' then coalesce(conta_destino_id, conta_origem_id) end
   where id = p_id;
  -- Quem só lê passa pelo select acima, mas a política não deixa o update mexer em nada.
  if not found then
    raise exception 'Sem permissão para editar';
  end if;
end;
$$;

revoke execute on function public.editar_transferencia(bigint, numeric, date, text) from public, anon;
grant execute on function public.editar_transferencia(bigint, numeric, date, text) to authenticated;
