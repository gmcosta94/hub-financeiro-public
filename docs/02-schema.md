# Schema do banco — proposta

Postgres. Nomes em português, snake_case, singular. Toda tabela tem `id` (bigint identity), `criado_em`, `atualizado_em`. Dinheiro em `numeric(14,2)`; quantidade de ativo em `numeric(20,8)`. Controle de acesso por linha ligado em todas as tabelas.

Isto é o desenho, não a migration. Os tipos e restrições exatos ficam para a fase 0.

## Convenções que valem para tudo

- **Sinal**: em `lancamento`, despesa e receita são positivas; estorno/devolução é negativo na mesma categoria. A natureza vem da categoria.
- **Competência**: sempre o dia 1 do mês de orçamento. Em conta, é o mês da data. Em cartão, é o mês em que a fatura fecha: o cartão vence dia 1 e fecha entre os dias 27 e 29, então quase sempre coincide com o mês da compra; compras feitas depois do fechamento caem no mês seguinte. A data de fechamento é informada por fatura (padrão 28). A compra feita no próprio dia do fechamento (o "melhor dia de compra") já cai no mês seguinte. A função `competencia_de` calcula a sugestão; a tela de lançamento mostra o mês sugerido e deixa trocar entre o mês da data e o seguinte.
- **Transferência não é lançamento**: aporte, resgate e pagamento de fatura não entram em realizado × orçado de despesa.
- **Bolso**: toda posição de investimento e todo saldo guardado pertence a exatamente um bolso (carteira principal, satélite ou um projeto).

## Cadastros

**`categoria`** — dois níveis: grupo → categoria.
`pai_id` (nulo no grupo), `nome`, `natureza` (receita | despesa), `destino` (gasto_do_mes | metas | investimentos), `custo_de_vida` (bool), `conta_na_poupanca` (bool), `ordem`, `ativa`.
Restrição: lançamento só aponta para categoria (nível 2).

**`item`** — o tipo de gasto dentro da categoria ("Refeições Fora", "Compras de Mercado"), ou a fonte de renda ("Empresa A"). É o segundo e último nível da classificação; o detalhe de cada lançamento ("Mamma Jamma") vai em `lancamento.observacao`.
`nome`, `categoria_id`, `usos` (para ordenar as sugestões), `ativo`.
Até 13/11/2026 havia uma tabela `subcategoria` pendurada no item; ela virou o próprio item e foi removida (migration `20261113000003`).

**`conta`**
`nome`, `tipo` (corrente | cartao | corretora | reserva | cripto), `moeda` (BRL | USD), `dia_fechamento_padrao`, `dia_vencimento` (só cartão), `conta_pagamento_id` (de onde a fatura é paga), `ativa`.
Só o cartão principal e a Conta ficam ativos. Três cartões antigos entram inativos, para carregar o histórico (um deles ainda tem uma parcela em aberto).

**`regra_categorizacao`**
`padrao` (texto normalizado: minúsculas, sem acento, sem sufixo de parcela e de data), `tipo_match` (exato | contem | prefixo), `item_id`, `categoria_id`, `prioridade`, `origem` (historico | correcao | manual), `acertos`, `erros`.
Cada correção feita na revisão cria ou ajusta uma regra.

## Lançamentos

**`fatura`** — uma por cartão e mês.
`conta_id`, `competencia`, `data_fechamento`, `data_vencimento`, `status` (aberta | fechada | conferida | paga), `total_pdf` (total lido do PDF, para bater com a soma).

**`lancamento`**
`data` (data real da compra), `competencia`, `valor`, `conta_id`, `fatura_id` (se cartão), `categoria_id`, `descricao_original`, `item_id`, `origem_input` (manual | atalho | recorrente | parcela | fatura_pdf | migracao), `status` (pendente | confirmado), `conciliado` (bool: bateu com a fatura), `compra_parcelada_id`, `parcela_numero`, `recorrencia_id`, `projeto_id` (despesa paga com dinheiro de um projeto), `chave_dedup`, `observacao`.

- `status = pendente` é a caixa de entrada: tudo que chega por atalho, recorrência ou PDF sem categoria certa fica aqui até a revisão.
- `chave_dedup` = conta + data + valor + descrição normalizada; índice único parcial para barrar duplicata de importação.

**`compra_parcelada`**
`descricao`, `item_id`, `categoria_id`, `conta_id`, `valor_total`, `n_parcelas`, `data_compra`, `primeira_competencia`.
Ao criar, gera os N lançamentos (o último absorve a diferença de centavos). `editar_parcelas` (migration `20261229000003`) muda o parcelamento ao editar ou revisar um lançamento: um à vista vira a parcela 1 de uma compra nova (o atalho não traz o parcelamento), e numa compra já parcelada as outras parcelas acompanham categoria, item, conta, observação e projeto; mudar o número de parcelas ou o total redistribui os valores, e voltar a 1 deixa só este lançamento com o total. Parcelas conferidas com a fatura (`conciliado`) não mudam. Na tela, o valor digitado pode ser o total ou o de cada parcela.

**`recorrencia`**
`observacao`, `item_id`, `categoria_id`, `conta_id`, `valor_estimado`, `dia_previsto`, `periodicidade` (mensal | anual, no mês de `inicio`), `inicio`, `fim`, `ativa`, `ultimo_mes_gerado`.
Nasce de um lançamento real (`criar_recorrencia`), escolhido na tela ou sugerido por `v_recorrencia_sugerida`. Ao abrir o app, `gerar_recorrentes()` cria o pendente de cada mês ainda não gerado; apagar um pendente pula o mês sem que ele volte. Confirmar um gerado atualiza `valor_estimado` com o valor confirmado.

**`importacao`** — uma por PDF ou colagem de texto.
`fatura_id`, `tipo` (pdf | texto), `hash_arquivo`, `linhas_lidas`, `conciliadas`, `novas`, `divergentes`.
O PDF em si não é guardado.

**`importacao_linha`** — cada linha lida, com o resultado da conciliação.
`importacao_id`, `data`, `descricao`, `valor`, `parcela_txt`, `resultado` (bateu | nova | divergente | ignorada), `lancamento_id`.

**`transferencia`**
`data`, `competencia`, `valor`, `conta_origem_id`, `conta_destino_id`, `tipo` (aporte | resgate | pagamento_fatura | amortizacao | entre_contas), `bolso_id` (destino ou origem: reserva, carteira ou projeto), `fatura_id`, `observacao`.
É o que a tela chama de lançar "Investimentos" ou "Metas → Projetos Futuros": escolhe-se o destino e o valor. Seguro de vida não passa por aqui; é `lancamento` de despesa.

## Orçamento

**`cenario`** — Ideal, Reduzido, Mínimo, Economia. `nome`, `ordem`. São modelos: o orçamento de um mês começa de um cenário (`aplicar_cenario`) ou do mês anterior (`copiar_orcamento`) e depois é ajustado. Na aba Orçamento se cria um cenário (em branco ou cópia de outro, `criar_cenario`), renomeia e apaga (apagar leva os valores dele; meses já preenchidos não mudam).

**`orcamento`** (migration `20261113000005`)
Um valor de um mês (`competencia`) **ou** de um cenário (`cenario_id`), para exatamente uma destas coisas: `categoria_id` (a linha inteira, ou "Outros gastos" quando a linha é detalhada), `item_id` (um item da categoria) ou `bolso_id` (reserva, carteira, amortização ou projeto). O total de uma linha é a soma do que a compõe.
As linhas do mês são as da aba Resultados: cada categoria, mais "Poupança e Investimentos" e "Metas" como uma linha só cada (`v_linha_categoria`, `v_linha_bolso` dizem a que linha pertence cada categoria e bolso).
Funções: `resultado_mes` (realizado × orçado de um mês, ou o orçado de um cenário), `orcamento_detalhe` (o detalhe de uma linha), `orcar_linha` (regrava uma linha), `poupanca_mes` (para a taxa de poupança), `aplicar_cenario`, `copiar_orcamento`, `salvar_cenario`, `criar_cenario`, `criar_item` (novo item numa categoria, pela linha expandida do orçamento; nome repetido reativa o que existe).

**Descontos** — grupo de categorias (Pessoal A, Pessoal B, Custos da PJ) com `destino = desconto`. Não são lançados: entram só no orçamento, e no realizado valem o mesmo que o orçado.

## Projetos

Decidido em 13/11/2026 (substitui a decisão de 11/11): projetos têm alvo nominal e rendem 100% do CDI; o saldo é estimado pelo CDI de cada mês. Só a aposentadoria usa reais de hoje e taxa real (ver `objetivo`). Detalhes em `docs/06-fases-2-a-5.md`.

**`projeto`** (migration `20261113000006`) — os Projetos Futuros de Metas (viagem, carro, reforma, educação) e a Reserva de Emergência, que tem alvo e prazo mas conta na poupança (o bolso dela aponta para o projeto e continua com `conta_na_poupanca`).
`nome`, `valor_alvo`, `inicio`, `fim`, `pct_cdi` (1 = 100% do CDI), `saldo_inicial` + `saldo_inicial_em` + `saldo_definido_em` (o ponto de partida da estimativa), `status` (ativo | realizado | cancelado). O horizonte é calculado: até 12 meses curto, até 36 médio, depois longo.
Saldo estimado = saldo de partida corrigido pelo CDI + aportes − resgates no bolso, cada um corrigido desde a sua data, − gastos pagos com o dinheiro do projeto. Entra o que é posterior ao ponto de partida (no mesmo dia, o que foi registrado depois dele). "Corrigir saldo" (`corrigir_saldo_projeto`) troca o ponto de partida pelo saldo real do banco.

Projeto que acaba com dinheiro no bolso: ao marcá-lo como realizado ou cancelado, o app pergunta o que foi feito com o saldo (`liquidar_projeto`, com o saldo estimado no dia escolhido). Liquidar = o dinheiro foi resgatado e já gasto: vira um gasto em Projetos Realizados pago com o projeto (zera o bolso e não entra no mês). Passar para outro projeto = resgate deste e aporte no outro, no mesmo dia. Continuar guardado = o saldo segue no patrimônio.

Aportes e resgates (`transferencia` dos tipos aporte e resgate) têm histórico por bolso em `v_movimento_bolso`, mostrado no cartão da reserva e no editor de cada projeto; `conta_no_saldo` diz se o registro entra no saldo estimado (os de antes do saldo de partida já estão dentro do saldo informado, pela mesma `depois_do_saldo`). `editar_transferencia(id, valor, data, tipo)` corrige valor, data (com a competência) e sentido; apagar é direto na tabela. Em Lançamentos eles ficam no fim do mês, em "Guardado e resgatado no mês", com um atalho no topo.

**`v_mes_lancamento`** (migration `20261221000001`) — uma linha por competência com registro: quantos lançamentos (pendentes inclusive) e quantas transferências. Alimenta o filtro de meses no topo de Lançamentos (um mês, vários, um ano ou todos, separados por ano); anos novos e retroativos aparecem sozinhos. Como a API devolve no máximo 1.000 linhas por consulta, a tela busca em páginas (`app/src/lib/buscarTudo.ts`): sem isso, a lista e os totais de vários meses sairiam cortados sem aviso.

Gasto do projeto = lançamento em Projetos Realizados com `projeto_id`. Com `pago_com_projeto` baixa o saldo e fica fora do mês; sem, entra em Metas no mês. Os dois contam como já gasto.
Funções: `projetos_situacao` (alvo, separado, já gasto, falta, aporte necessário), `projecao_projetos` (mês a mês), `criar_projeto`, `editar_projeto`, `corrigir_saldo_projeto`, `apagar_projeto` (recusa se houver aportes ou resgates; gastos ligados ficam, sem o projeto), `fator_cdi`, `cdi_mensal_projetado`. O aporte necessário é o `PMT` da planilha (pagamento no início do mês, prazo por `DATEDIF`), com o prazo contado do maior entre o mês atual e o início. Desde a migration `20261229000001`, o mês do término também recebe aporte (sem render nele): o prazo vai do maior entre o mês atual e o início até o mês do fim, inclusive, e a projeção e a sugestão do Orçamento incluem esse mês.

**`objetivo`** + **`objetivo_bolso`** (migration `20261114000001`) — alvo de patrimônio para um conjunto de bolsos. Hoje só a Aposentadoria: renda mensal alvo, taxa de retirada, taxa real premissa e data alvo, editáveis na tela Carteira; bolsos: carteira principal e satélite (a previdência fica de fora). `objetivo_situacao` dá alvo, progresso e o aporte mensal necessário pela premissa e pela rentabilidade real realizada. `projecao_objetivo(objetivo, aporte, taxa real)` (migration `20261230000002`) projeta o patrimônio dos bolsos ano a ano até a data alvo, em reais de hoje, com o aporte dado e sem novos aportes, e diz o mês em que o aporte alcança o alvo (mesma conta de `aporte_mensal`: aporte no início do mês). Desenho original:
- Aposentadoria: `renda_mensal_alvo` e `taxa_retirada_anual`; o alvo é renda × 12 ÷ taxa de retirada. Usa `taxa_real_premissa` para calcular o aporte necessário até `data_alvo`.

**`objetivo_bolso`** — quais bolsos contam para o objetivo. Aposentadoria: carteira principal e satélite; a reserva pode ser incluída por opção.

A rentabilidade real realizada (12, 24, 36 meses e desde o início) aparece ao lado da premissa como checagem, com o aporte recalculado em cada uma. Ela não dirige o plano.

**`parametro`** — chave/valor para premissas globais. Hoje: `cdi_mensal_projetado` (vazio = o último mês fechado da série). Na fase 4 entra `inflacao_anual_projetada`.

**`indice`** — séries públicas mensais (% ao mês). `nome`, `competencia`, `valor`. O CDI (Banco Central, SGS 4391) é buscado pelo próprio app quando falta algum mês fechado (`gravar_indice`); o mês corrente e o futuro usam o CDI projetado. Na fase 4 entra o IPCA.

## Investimentos (fases 4 e 5; desenhado agora para não retrabalhar)

**`bolso`** — `nome`, `tipo` (carteira_principal | carteira_satelite | reserva | projeto | amortizacao), `projeto_id`. A tabela nasce na fase 0, porque as transferências da fase 1 já apontam para ela.

Primeira entrega da fase 4 (migration `20261113000007`, 13/11/2026):

**`bloco`** — RF Brasil, RV Brasil, RF EUA, RV EUA, Reserva de valor. `classe`, `regiao`, `peso_meta` (peso do bloco na carteira; na principal nasce com x = 35% do briefing), `ordem`, `bolso_id` (a carteira do bloco; até a migration `20261223000001`, nulo = principal). Na satélite, `blocos_por_grupo(bolso)` cria um bloco por grupo do MyProfit (meta zero até definir) e põe nele os ativos sem bloco; a carga da carteira chama de novo no fim. Nome único por carteira.

**Previdência** — bolso à parte (`tipo = previdencia`), fora da carteira principal e da satélite, contando na poupança. Fundos do MyProfit vão para ele; a posição é "1 posição" com o saldo como preço, porque cotas mudam numa portabilidade.

**`ativo`** — `ticker`, `nome`, `grupo` (como no MyProfit), `moeda` (BRL | USD), `bolso_id` (carteira principal, satélite ou previdência), `bloco_id` e `peso_no_bloco` (principal e satélite). Meta do ativo = peso do bloco × peso no bloco ÷ soma dos pesos do bloco. Ativo da meta sem posição entra com quantidade zero, para a sugestão poder apontá-lo.

**`movimentacao`** — `data`, `ativo_id`, `tipo` (posicao_inicial | compra | venda | provento | ajuste), `quantidade` (positiva; em ajuste, com sinal), `valor_brl`, `origem` (manual | myprofit). A carteira parte da posição de 13/11/2026 do MyProfit (`posicao_inicial`, com o custo total). Preço médio: compra soma ao custo; venda tira a parte proporcional; ajuste (desdobramento, bonificação) muda só a quantidade.

**`cotacao`** — `ativo_id`, `data`, `preco` (na moeda do ativo), `fonte`. Atualizado à mão na tela (`gravar_cotacoes`); a carga usa o preço implícito do MyProfit (total atual ÷ quantidade). Desde a migration `20261223000004`, "Atualizar preços" busca os preços da B3 na lista pública da brapi (sem chave; o app baixa a lista inteira, sem dizer quais ativos tem) e grava com `fonte = 'brapi'`; o "+ ativo" das metas busca o ticker ou o nome na mesma lista e o ativo novo chega com nome, grupo e o preço de hoje. Desde a migration `20261224000001`, os ativos em dólar também: o app pergunta ao Worker do site (`/api/eua/busca` e `/api/eua/precos`, em `app/worker/bolsa-eua.js`), que consulta o Yahoo Finance só para quem está logado (confere a sessão no Supabase) e repassa apenas o texto da busca ou os tickers; a cotação fica com `fonte = 'yahoo'`.

**`cambio`** — `data`, `usd_brl`, `fonte`. O app busca o dólar do Banco Central (SGS 1, `gravar_cambio`); câmbio digitado não é sobrescrito.

Funções: `posicao_carteira` (quantidade, custo, proventos, preço, valor), `alocacao_carteira` (peso real × meta), `sugestao_aporte` (cada ativo recebe na proporção do que falta para a meta depois do aporte; nada é vendido).

**Gerir carteiras (migration `20261223000001`):** a principal é fixa; satélites se criam, renomeiam e apagam na tela ("Gerir carteiras", no cartão "Carteiras · meta × real"). `bolso.peso_meta` é o peso-alvo de cada carteira e da previdência no total delas (a reserva fica fora; somam 100%; nasce com tudo na principal). Todo `bloco` agora tem `bolso_id` (os da principal deixaram de ser nulos) e cada carteira tem os próprios blocos, com nome único dentro dela.
- `distribuicao_carteiras()`: valor, peso real e meta de cada carteira (principal, satélites, previdência e não alocados).
- `sugestao_aporte_carteiras(valor)`: quanto vai para cada carteira (na proporção do que falta para a meta depois do aporte) e o ativo sugerido nela — o mais abaixo da meta (`sugestao_aporte`) ou, numa carteira sem metas, o único ativo dela. A tela deixa trocar o ativo, mudar o peso, tirar e pôr linhas; o valor de cada linha é o aporte × peso ÷ soma dos pesos.
- `salvar_carteiras(json)`: cria (satélite nova entra nos objetivos que contam a principal), renomeia e repesa, conferindo os 100%.
- Na tela de metas, os pesos dos ativos somam 100% dentro do bloco (ou ficam todos em zero), como os blocos na carteira; cada ativo mostra quanto fica na carteira (bloco × ativo) e no total (× meta da carteira), e "Dividir igual" reparte o bloco. O banco segue normalizando no bloco.
- Ativo que ainda não se tem (BTLG11, por exemplo) entra na meta por "+ ativo" num bloco (migration `20261223000003`): uma entrada de `salvar_metas_carteira` sem `ativo_id`, com ticker e moeda, cria o ativo nesta carteira com quantidade zero (ou reaproveita o ticker inativo; se ele estiver ativo em outra carteira, o banco recusa e pede para mudar pela ficha). Na tela, os ativos mudam de bloco arrastando pela alça ou tocando no nome, e o cabeçalho de cada bloco ordena por nome ou peso.
- `salvar_metas_carteira(bolso, blocos, ativos)`: grava de uma vez os blocos de uma carteira (novos, renomeados, apagados — os ativos deles ficam sem bloco), os pesos, o bloco de cada ativo e, se for o caso, a mudança de carteira (`mover_ativo`, que leva junto o histórico do ticker).
- `apagar_carteira(bolso)`: só satélite. Ativos, histórico, aportes, orçamento, fotos do patrimônio e objetivos passam para **Não alocados** (`tipo = nao_alocados`, oculto, sem meta); os blocos dela somem; o peso-alvo dela vai para a principal. Em "Gerir carteiras", "Não alocados" aparece só com ativos dentro, para movê-los. O novo lançamento não oferece esse bolso; Resultados e rentabilidade só o mostram com movimento.

**Ficha do ativo (migration `20261223000002`):** tocar num ativo (cartões das carteiras e da previdência) abre a ficha dele.
- `ativo_detalhe(ativo)`: dados, posição de hoje (de `posicao_carteira`), totais (comprado, vendido, proventos, proventos em 12 meses, primeira compra), lançamentos (o `historico_investimento` do ticker mais as `movimentacao` do app; os totais não contam a posição de partida, que já soma o histórico) e as cotações gravadas.
- `alocar_ativo(ativo, carteira, bloco)`: põe o ativo na principal ou numa satélite (por `mover_ativo`, levando o histórico) e num bloco dela; entrando num bloco diferente, o peso no bloco começa em zero. Um ativo está sempre numa carteira só.

Segunda entrega (migration `20261114000001`): **`historico_investimento`** (negociações e proventos do MyProfit antes da posição de partida, em reais; dólar do Banco Central de cada data) e rentabilidade pela taxa interna de retorno: `fluxos_investimento` (compra = dinheiro posto; venda e provento = dinheiro tirado; o valor de hoje fecha), `taxa_interna`, `rentabilidade_investimentos` (nominal e real, pelo IPCA de `indice`). Janelas de 12, 24 e 36 meses ficam para quando houver preços históricos. Metas sem histórico por enquanto (sem `vigente_desde`).

**`saldo_mensal`** — `conta_id`, `competencia`, `saldo`. Base do patrimônio líquido.

## Patrimônio e painéis (fase 5, migration `20261114000002`)

**`bem`** — `nome`, `natureza` (bem | divida), `ativo`, `ordem`. Apartamento, carro, saldo devedor do financiamento: o que não está em bolso nenhum.

**`bem_valor`** — `bem_id`, `em`, `valor` (sempre positivo; dívida entra negativa no patrimônio). Cada atualização é uma linha; vale a mais recente até a data.

**`patrimonio_mes`** — foto do patrimônio: `competencia`, `bolso_id` **ou** `bem_id`, `grupo`, `nome`, `valor`. O mês corrente é refeito (`fotografar_patrimonio`) quando quem edita abre os painéis; os meses passados ficam. Não há preço de mercado do passado, então a evolução começa em nov/2026.

Funções: `patrimonio_atual` (investimentos a mercado por bolso, reserva e projetos pelo saldo estimado, bens e dívidas), `patrimonio_evolucao` (fotos e o aportado acumulado em investimentos desde 2017), `resultado_ano` (`resultado_mes` dos 12 meses), `poupanca_ano` (taxa de poupança orçada, realizada e acumulada no ano) e `itens_ano` (`orcamento_detalhe` dos 12 meses).

## Relatório de resultados (migration `20261117000001`)

**`resultados_ano(p_ano, p_conta_id)`** — o relatório da aba Resultados: uma linha por linha do relatório e por mês do ano, mais o total do ano (`competencia` nula).

- **Linhas do relatório:**
  - `tipo` `linha`: cada linha de `resultado_mes`;
  - `tipo` `bloco`: o subtotal de cada bloco;
  - `tipo` `total`: Investido + gasto, Saldo do mês, Resgates da reserva e Saldo total (até a migration `20261130000002`: Renda líquida, Investido + gasto e Saldo).
- **Colunas de cada célula:** `orcado`, `realizado`, `anterior` (o realizado do mês anterior) e `ganhos` (os ganhos realizados do período).
- **`sentido`:** diz a cor da variação.
  - `1`: mais é melhor (ganhos, investimentos, metas, renda líquida e saldo);
  - `-1`: menos é melhor (descontos e gastos);
  - `0`: sem juízo (investido + gasto).
- **Mês sem lançamento:** antes do histórico ou ainda por vir, tem realizado nulo, e por isso não entra na análise horizontal.
- **Total do ano:**
  - orçado e realizado somam só os meses que já têm realizado;
  - o anterior soma os mesmos meses do ano anterior.

**Por meio de pagamento (migration `20261119000002`):** `resultado_mes` e `resultados_ano` aceitam `p_conta_id` opcional. Com ele, o demonstrativo considera:

- os lançamentos daquela conta;
- os aportes que saíram dela e os resgates que entraram nela;
- os descontos zerados, porque não passam por conta;
- o orçado nulo, porque o orçamento não é por conta.

A base da análise vertical continua sendo os ganhos de todas as contas. No cartão, o "Investido + gasto" do mês é o valor da fatura.

**Linhas abertas, resgates da reserva e detalhe (migration `20261130000002`):** `resultados_ano` passa a montar as linhas com `resultados_linhas()` e `resultados_registros()`, sem usar `resultado_mes` (que segue igual para Orçamento e Painéis).

- Sem Descontos e sem Renda líquida.
- Poupança e Investimentos e Metas abrem em linhas: as categorias do grupo (o seguro de vida, por exemplo) e cada bolso, com aportes − resgates do mês. O orçado feito no grupo inteiro aparece só no bloco.
- Os resgates da Reserva de Emergência saem da Poupança e ficam na linha "Resgates da reserva". Assim, aplicar e resgatar no mesmo mês aparecem os dois. Resgates dos outros bolsos (carteiras, projetos) continuam descontados no próprio bolso.
- Totais, nesta ordem: Investido + gasto, **Saldo do mês** (ganhos − tudo o que foi investido ou gasto), Resgates da reserva e **Saldo total** (saldo do mês + resgates da reserva, igual ao antigo Saldo).
- `chave` de cada linha: `l<categoria>`, `c<categoria>` (Poupança e Metas), `k<bolso>`, `b<bloco>` e as dos totais.
- **`resultados_detalhe(p_chave, p_inicio, p_fim, p_conta_id)`:** os registros por trás de uma linha (ou de um bloco inteiro), como somam no relatório. A tela abre ao clicar no valor; do mês, leva a Lançamentos já filtrado (`#/lancamentos?mes=…&conta=…&categoria=…&guardado=1`).

**Ano futuro e itens nos Resultados (migration `20261229000002`):** um mês depois do atual entra no demonstrativo se já tiver lançamento (parcelas, contas já registradas), marcado como previsto, mas fica fora do total do ano; num ano que ainda não começou, o total soma o previsto. O seletor de ano, no canto do cabeçalho da tabela, vai do primeiro ao último ano com lançamento. `resultados_itens(ano, conta)` dá o valor de cada item por linha e mês, com as mesmas regras de `resultados_registros`; a tela abre cada categoria nos itens (seta) ou todas de uma vez. `resultados_detalhe_item(chave, item, início, fim, conta)` (migration `20261230000001`) lista os lançamentos de um item; a tela abre ao clicar no valor do item num mês ou no total.

**Ordem dos Resultados para as outras telas (migration `20261130000003`):** `v_categoria_bloco` diz o bloco de cada categoria e a posição dele (1 Ganhos, 3 Poupança e Investimentos, 4 Metas, 5 Custo de Vida, 6 Fora do Custo de Vida, 7 Descontos, que não entram nos Resultados). `resultados_linhas()` lê dela, e `v_item` ganhou `bloco`, `bloco_ordem` e `categoria_ordem`. Cadastros → "Categorias e itens" (uma aba só desde então) mostra um cartão por categoria nessa ordem, com os itens dentro: tocar num item abre a edição dele (renomear, mover, mesclar, inativar e, se nenhum lançamento o usa, apagar; o banco recusa se ele estiver numa recorrência, orçamento ou parcelamento), e "editar" abre a categoria (nome, ocultar, lista de itens e novo item).

## Acesso

**`membro`** — `user_id` (do provedor de autenticação), `nome`, `papel` (editor | leitor).

Políticas: quem está em `membro` lê tudo; só `editor` escreve. O endpoint do atalho usa um token próprio, revogável, que só consegue inserir lançamento pendente.

## Views principais

- `v_realizado_orcado` — por competência, cenário, categoria e item. Em Metas, aplica a regra de contagem do doc 01.
- `v_taxa_poupanca` — (aportes em reserva, carteiras e amortização − resgates) ÷ renda. Sem seguro de vida e sem aportes em projetos.
- `v_objetivo_acompanhamento` — alvo, valor atual, aporte necessário pela premissa e pelas rentabilidades realizadas.
- `v_fatura_resumo` — total lançado × total do PDF, pendências.
- `v_projeto_projecao`, `v_projeto_acompanhamento`.
- `v_posicao`, `v_alocacao_real_x_meta`, `v_sugestao_aporte`.
- `v_patrimonio`.

## Migração do histórico de 2026

1. `Gastos` (1.773 linhas) → `lancamento`, exceto a categoria "Investimentos". "Metas" vira Projetos Realizados.
2. "Investimentos": seguros → `lancamento` em Seguro de Vida; assinatura de curso → `lancamento` em Conhecimento; aportes e resgates → `transferencia`.
3. Descrição: extrair o sufixo "Nx - k" para `compra_parcelada` + `parcela_numero`, e a data "dd/mm" para `data`; o que sobra, normalizado, vira o `item`.
4. Itens: a migração cria um por descrição; `scripts/limpar_itens.py` os agrupa no tipo de gasto e passa o detalhe para a observação.
5. `Ganhos` (70 linhas) → `lancamento` de receita.
6. Regras de categorização semeadas com as descrições repetidas.
7. Conferência: soma por mês e categoria do banco tem que bater com a planilha.
