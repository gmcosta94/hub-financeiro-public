-- Ativos da B3 pela busca do app (lista pública da brapi): o ativo novo da meta chega
-- com nome, grupo e o último preço, que vira a cotação de hoje (fonte 'brapi'); e
-- "Atualizar preços" pode gravar preços buscados na B3 com essa fonte.

-- 1. Cotações com a fonte de cada preço (manual, se não vier) ---------------------------
create or replace function public.gravar_cotacoes(p_valores jsonb, p_data date default current_date,
                                                  p_usd_brl numeric default null)
returns void
language plpgsql
set search_path = public
as $$
begin
  insert into cotacao (ativo_id, data, preco, fonte)
  select (e ->> 'ativo_id')::bigint, p_data, (e ->> 'preco')::numeric,
         case when e ->> 'fonte' = 'brapi' then 'brapi' else 'manual' end
    from jsonb_array_elements(coalesce(p_valores, '[]'::jsonb)) e
   where (e ->> 'preco')::numeric > 0
  on conflict (ativo_id, data) do update set preco = excluded.preco, fonte = excluded.fonte;
  if p_usd_brl is not null then
    insert into cambio (data, usd_brl, fonte) values (p_data, p_usd_brl, 'manual')
    on conflict (data) do update set usd_brl = excluded.usd_brl, fonte = excluded.fonte;
  end if;
end;
$$;

-- 2. Ativo novo da meta com nome, grupo e preço da B3 ---------------------------------
create or replace function public.salvar_metas_carteira(p_bolso_id bigint, p_blocos jsonb, p_ativos jsonb)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  e      jsonb;
  v_id   bigint;
  v_soma numeric;
  v_mapa jsonb := '{}';
  v_tipo text := (select tipo from bolso where id = p_bolso_id);
  v_ticker text;
  v_de     bigint;
  v_ativo  boolean;
begin
  if v_tipo is null or v_tipo not in ('carteira_principal', 'carteira_satelite', 'previdencia', 'nao_alocados') then
    raise exception 'Carteira inválida.';
  end if;
  if v_tipo = 'nao_alocados' and jsonb_array_length(coalesce(p_blocos, '[]')) > 0 then
    raise exception 'Não alocados não tem blocos.';
  end if;
  select coalesce(sum((x ->> 'peso')::numeric), 0) into v_soma from jsonb_array_elements(coalesce(p_blocos, '[]')) x;
  if v_soma > 0 and abs(v_soma - 1) > 0.0005 then
    raise exception 'Os blocos somam %, e não 100%%.', round(v_soma * 100, 1);
  end if;

  -- Blocos que saem: os ativos deles ficam sem bloco.
  update ativo set bloco_id = null
   where bolso_id = p_bolso_id
     and bloco_id in (select b.id from bloco b
                       where b.bolso_id = p_bolso_id
                         and b.id::text not in (select x ->> 'id' from jsonb_array_elements(coalesce(p_blocos, '[]')) x
                                                 where x ->> 'id' is not null));
  delete from bloco b
   where b.bolso_id = p_bolso_id
     and b.id::text not in (select x ->> 'id' from jsonb_array_elements(coalesce(p_blocos, '[]')) x
                             where x ->> 'id' is not null);

  -- Nomes trocados podem colidir no meio do caminho (A↔B): renomeia em duas passadas.
  update bloco b set nome = '~' || b.id
   where b.bolso_id = p_bolso_id;

  for e in select x from jsonb_array_elements(coalesce(p_blocos, '[]')) with ordinality as t(x, n) order by n loop
    if nullif(e ->> 'id', '') is null then
      insert into bloco (nome, bolso_id, peso_meta, ordem)
      values (trim(e ->> 'nome'), p_bolso_id, (e ->> 'peso')::numeric, 0)
      returning id into v_id;
    else
      v_id := (e ->> 'id')::bigint;
      update bloco set nome = trim(e ->> 'nome'), peso_meta = (e ->> 'peso')::numeric
       where id = v_id and bolso_id = p_bolso_id;
    end if;
    v_mapa := v_mapa || jsonb_build_object(coalesce(e ->> 'chave', e ->> 'id'), v_id, v_id::text, v_id);
  end loop;

  -- Ordem: a de chegada.
  update bloco b set ordem = o.n
    from (select (v_mapa ->> coalesce(x ->> 'chave', x ->> 'id'))::bigint as id, n
            from jsonb_array_elements(coalesce(p_blocos, '[]')) with ordinality as t(x, n)) o
   where b.id = o.id;

  for e in select * from jsonb_array_elements(coalesce(p_ativos, '[]')) loop
    v_id := nullif(e ->> 'ativo_id', '')::bigint;
    -- Ativo novo (ainda sem posição): cria nesta carteira, ou reaproveita o ticker
    -- se ele já existir aqui ou estiver inativo em outra.
    if v_id is null then
      v_ticker := upper(trim(e ->> 'ticker'));
      if coalesce(v_ticker, '') = '' then
        raise exception 'Ativo novo sem ticker.';
      end if;
      select id, bolso_id, ativo into v_id, v_de, v_ativo from ativo where upper(ticker) = v_ticker;
      if v_id is null then
        insert into ativo (ticker, moeda, bolso_id, nome, grupo)
        values (v_ticker, coalesce(nullif(e ->> 'moeda', ''), 'BRL'), p_bolso_id,
                nullif(trim(e ->> 'nome'), ''), nullif(trim(e ->> 'grupo'), ''))
        returning id into v_id;
      elsif v_de <> p_bolso_id and v_ativo then
        raise exception '% já está em %: mude a carteira na ficha dele.', v_ticker, (select nome from bolso where id = v_de);
      else
        update ativo set ativo = true where id = v_id;
        perform mover_ativo(v_id, p_bolso_id);
      end if;
      -- Preço que veio da busca na B3: vira a cotação de hoje.
      if (e ->> 'preco_bolsa')::numeric > 0 then
        insert into cotacao (ativo_id, data, preco, fonte)
        values (v_id, current_date, (e ->> 'preco_bolsa')::numeric, 'brapi')
        on conflict (ativo_id, data) do update set preco = excluded.preco, fonte = excluded.fonte;
      end if;
    end if;
    if nullif(e ->> 'bolso_id', '') is not null and (e ->> 'bolso_id')::bigint <> p_bolso_id then
      perform mover_ativo(v_id, (e ->> 'bolso_id')::bigint);
    else
      update ativo
         set bloco_id = (v_mapa ->> (e ->> 'bloco'))::bigint,
             peso_no_bloco = coalesce((e ->> 'peso')::numeric, 0)
       where id = v_id and bolso_id = p_bolso_id;
    end if;
  end loop;
end;
$$;

revoke execute on function public.gravar_cotacoes(jsonb, date, numeric) from public, anon;
grant execute on function public.gravar_cotacoes(jsonb, date, numeric) to authenticated;
revoke execute on function public.salvar_metas_carteira(bigint, jsonb, jsonb) from public, anon;
grant execute on function public.salvar_metas_carteira(bigint, jsonb, jsonb) to authenticated;
