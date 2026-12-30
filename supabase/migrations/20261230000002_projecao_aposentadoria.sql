-- Projeção de um objetivo (a aposentadoria): quanto o patrimônio dos bolsos do
-- objetivo vale em cada ano até a data alvo, em reais de hoje, com um aporte mensal
-- escolhido e sem novos aportes. Mesma conta de aporte_mensal: o aporte entra no
-- início do mês e rende a taxa real mensal equivalente à anual.
--
-- Devolve um ponto por ano (hoje, cada dezembro e o mês da data alvo) e, em todas as
-- linhas, o mês em que o aporte escolhido alcança o alvo (null se não alcança em 100
-- anos).

create function public.projecao_objetivo(
  p_objetivo_id bigint,
  p_aporte      numeric,
  p_taxa_real   numeric default null
)
returns table (
  competencia date,
  com_aporte  numeric,
  sem_aporte  numeric,
  alvo        numeric,
  atinge_em   date
)
language plpgsql
stable
security invoker
set search_path = public
as $$
declare
  o       objetivo;
  v_ids   bigint[];
  v_valor numeric;
  v_alvo  numeric;
  v_i     float8;
  v_a     float8 := greatest(coalesce(p_aporte, 0), 0);
  v_n     int;
  v_hoje  date := date_trunc('month', current_date)::date;
  v_c     float8;
  v_k     float8;
begin
  select * into o from objetivo where id = p_objetivo_id;
  if not found then
    return;
  end if;
  select array_agg(bolso_id) into v_ids from objetivo_bolso where objetivo_id = o.id;
  select coalesce(sum(p.valor_brl), 0) into v_valor from posicao_carteira() p where p.bolso_id = any (v_ids);
  v_alvo := o.renda_mensal_alvo * 12 / o.taxa_retirada_anual;
  v_i := power(1 + coalesce(p_taxa_real, o.taxa_real_anual)::float8, 1.0 / 12) - 1;
  v_n := greatest((extract(year from age(date_trunc('month', o.data_alvo), v_hoje)) * 12
                 + extract(month from age(date_trunc('month', o.data_alvo), v_hoje)))::int, 0);

  -- Meses até o alvo: V_k = (V0 + c)(1+i)^k - c, com c = A(1+i)/i.
  if v_valor >= v_alvo then
    v_k := 0;
  elsif v_i = 0 then
    v_k := case when v_a > 0 then (v_alvo - v_valor) / v_a end;
  else
    v_c := v_a * (1 + v_i) / v_i;
    v_k := case when v_valor + v_c > 0 and v_i > 0 then ln((v_alvo + v_c) / (v_valor + v_c)) / ln(1 + v_i) end;
  end if;
  atinge_em := case when v_k is not null and v_k <= 1200
                    then (v_hoje + make_interval(months => ceil(v_k - 1e-9)::int))::date end;
  alvo := round(v_alvo, 2);

  for k in 0 .. v_n loop
    competencia := (v_hoje + make_interval(months => k))::date;
    continue when k > 0 and k < v_n and extract(month from competencia) <> 12;
    sem_aporte := round((v_valor * power(1 + v_i, k))::numeric, 2);
    com_aporte := round((v_valor * power(1 + v_i, k)
                         + case when v_i = 0 then v_a * k
                                else v_a * (1 + v_i) * (power(1 + v_i, k) - 1) / v_i end)::numeric, 2);
    return next;
  end loop;
end;
$$;

revoke execute on function public.projecao_objetivo(bigint, numeric, numeric) from public, anon;
grant execute on function public.projecao_objetivo(bigint, numeric, numeric) to authenticated;
