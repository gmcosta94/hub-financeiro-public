import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { supabase } from '../lib/supabase'
import { centavosTexto, hojeISO, lerDigitado, mesCurto, nomeDoDia, paraNumero, reais, reaisInteiros } from '../lib/formato'
import { Cartao, Segmentos } from '../lib/graficos'
import { atualizarCambio } from '../lib/indices'
import {
  buscarNaBolsa,
  buscarNosEua,
  GRUPO_DO_TIPO,
  GRUPO_EUA,
  precosDaBolsa,
  precosDosEua,
  type AtivoBolsa,
} from '../lib/bolsa'
import { useRentabilidade, useReserva } from '../lib/investimentos'
import { Aposentadoria, ProjecaoObjetivo, TabelaRentabilidade } from './Rentabilidade'
import { Reserva } from './Reserva'

/**
 * Aba Investimentos, do mais importante para o detalhe:
 * 1. total investido, a rentabilidade geral e a composição;
 * 2. objetivos: aposentadoria e reserva de emergência;
 * 3. rentabilidade de cada carteira desde o início;
 * 4. distribuição entre as carteiras (meta × real, "Gerir carteiras"), a principal e
 *    cada satélite com meta × real por bloco (abre nos ativos), o aporte do mês e a
 *    previdência.
 * A conta está no banco (distribuicao_carteiras, sugestao_aporte_carteiras,
 * alocacao_carteira, posicao_carteira, rentabilidade_investimentos, objetivo_situacao,
 * projetos_situacao). Preços à mão; câmbio e IPCA do Banco Central.
 */

type Alocacao = {
  ativo_id: number
  ticker: string
  moeda: 'BRL' | 'USD'
  bloco_id: number | null
  bloco: string | null
  bloco_ordem: number | null
  quantidade: number
  preco: number | null
  preco_em: string | null
  valor_brl: number | null
  custo_brl: number
  peso_real: number | null
  peso_meta: number
}
type TipoCarteira = 'carteira_principal' | 'carteira_satelite' | 'previdencia' | 'nao_alocados'
type CarteiraReal = {
  bolso_id: number
  nome: string
  tipo: TipoCarteira
  valor_brl: number
  peso_real: number | null
  peso_meta: number
}
type Posicao = {
  ativo_id: number
  ticker: string
  moeda: 'BRL' | 'USD'
  bolso_id: number
  quantidade: number
  preco: number | null
  valor_brl: number | null
  custo_brl: number
}
type Bloco = { id: number; nome: string; peso_meta: number; ordem: number; bolso_id: number }
type LinhaMeta = { chave: string; nome: string; real: number; meta: number; valor: number | null }
type GrupoMeta = LinhaMeta & { valor: number; itens: LinhaMeta[] }
type Folhas =
  | { tipo: 'precos' }
  | { tipo: 'operacao' }
  | { tipo: 'carteiras' }
  | { tipo: 'metas'; bolsoId: number; voltar?: boolean }
  | { tipo: 'ativo'; ativoId: number }

const pct = (v: number | null | undefined) => (v === null || v === undefined ? '–' : `${(v * 100).toFixed(1).replace('.', ',')}%`)
const num = (v: number, casas = 4) => v.toLocaleString('pt-BR', { maximumFractionDigits: casas })
const pctTexto = (v: number) => String(Math.round(v * 1000) / 10).replace('.', ',')
/** Fração em % curto: 1 casa de 10% para cima, até 2 abaixo disso (0,25%). */
const pctCurto = (v: number) =>
  `${(v * 100).toLocaleString('pt-BR', { maximumFractionDigits: Math.abs(v) >= 0.1 ? 1 : 2 })}%`
/** O que aparece de uma carteira: o que tem posição e o que tem meta (ainda a comprar). */
const visivel = (a: Alocacao) => a.quantidade !== 0 || a.peso_meta > 0

export function Carteira({ podeEditar }: { podeEditar: boolean }) {
  const [versao, setVersao] = useState(0)
  const [dados, setDados] = useState<{
    carteiras: CarteiraReal[]
    alocacoes: Record<number, Alocacao[]>
    posicao: Posicao[]
    blocos: Bloco[]
    cambio: { data: string; usd_brl: number } | null
  } | null>(null)
  const rent = useRentabilidade(versao, podeEditar)
  const reserva = useReserva(versao)
  const [folha, setFolha] = useState<Folhas | null>(null)
  const [aviso, setAviso] = useState<string | null>(null)

  useEffect(() => {
    if (!podeEditar) return
    let cancelado = false
    atualizarCambio().then((n) => {
      if (!cancelado && n > 0) setVersao((v) => v + 1)
    })
    return () => {
      cancelado = true
    }
  }, [podeEditar])

  useEffect(() => {
    let cancelado = false
    supabase.rpc('distribuicao_carteiras').then(async ({ data: d }) => {
      const carteiras = (d ?? []) as CarteiraReal[]
      const [p, b, c, ...alocs] = await Promise.all([
        supabase.rpc('posicao_carteira'),
        supabase.from('bloco').select('id,nome,peso_meta,ordem,bolso_id').order('ordem'),
        supabase.from('cambio').select('data,usd_brl').order('data', { ascending: false }).limit(1),
        ...carteiras.map((k) => supabase.rpc('alocacao_carteira', { p_bolso_id: k.bolso_id })),
      ])
      if (cancelado) return
      setDados({
        carteiras,
        alocacoes: Object.fromEntries(carteiras.map((k, i) => [k.bolso_id, (alocs[i].data ?? []) as Alocacao[]])),
        posicao: (p.data ?? []) as Posicao[],
        blocos: (b.data ?? []) as Bloco[],
        cambio: ((c.data ?? []) as { data: string; usd_brl: number }[])[0] ?? null,
      })
    })
    return () => {
      cancelado = true
    }
  }, [versao])

  const carteiras = useMemo(() => dados?.carteiras ?? [], [dados])
  const principal = carteiras.find((c) => c.tipo === 'carteira_principal')
  const satelites = carteiras.filter((c) => c.tipo === 'carteira_satelite')
  const prevCarteira = carteiras.find((c) => c.tipo === 'previdencia')
  const naoAlocados = carteiras.find((c) => c.tipo === 'nao_alocados')
  const alocacaoDe = (id: number | undefined) => (id === undefined ? [] : (dados?.alocacoes[id] ?? []))
  // Previdência é "1 posição": contribuição e resgate mexem só no valor.
  const previdencia = alocacaoDe(prevCarteira?.bolso_id).filter((a) => a.quantidade !== 0)
  const totalCarteiras = carteiras.reduce((s, c) => s + c.valor_brl, 0)
  const totalSatelites = satelites.reduce((s, c) => s + c.valor_brl, 0) + (naoAlocados?.valor_brl ?? 0)

  const distribuicao = useMemo(() => {
    const total = carteiras.reduce((s, c) => s + c.valor_brl, 0)
    return carteiras
      .filter((c) => c.tipo !== 'nao_alocados' || c.valor_brl !== 0)
      .map((c): GrupoMeta => {
        const grupos = agruparBlocos((dados?.alocacoes[c.bolso_id] ?? []).filter(visivel))
        const soAtivos = grupos.length === 1 && grupos[0].chave === 'sem-bloco'
        const itens = (soAtivos ? grupos[0].itens : grupos).map((g) => ({
          chave: g.chave,
          nome: g.nome,
          real: total > 0 ? (g.valor ?? 0) / total : 0,
          meta: c.peso_meta * g.meta,
          valor: g.valor,
        }))
        return { chave: `c${c.bolso_id}`, nome: c.nome, real: c.peso_real ?? 0, meta: c.peso_meta, valor: c.valor_brl, itens }
      })
  }, [carteiras, dados])

  function avisar(m: string) {
    setAviso(m)
    setTimeout(() => setAviso(null), 2500)
  }

  function salvo(m: string) {
    setFolha(null)
    setVersao((v) => v + 1)
    avisar(m)
  }

  /** Ficha do ativo, a partir da chave de um item dos cartões ("a<id>"; blocos não abrem). */
  const abrirAtivo = (chave: string) => {
    if (chave.startsWith('a')) setFolha({ tipo: 'ativo', ativoId: Number(chave.slice(1)) })
  }

  // Ativos que se pode comprar, por carteira (sem os não alocados).
  const ativosParaAporte = carteiras
    .filter((c) => c.tipo !== 'nao_alocados')
    .map((c) => ({
      carteira: c,
      ativos: alocacaoDe(c.bolso_id).filter(visivel),
    }))
  const todosOsAtivos = carteiras.flatMap((c) =>
    alocacaoDe(c.bolso_id)
      .filter(visivel)
      .map((a) => ({ ...a, saldo: c.tipo === 'previdencia' })),
  )
  const semPreco = todosOsAtivos.filter((a) => a.quantidade !== 0 && a.preco === null)

  const todos = rent.dados?.linhas.find((l) => !l.bolso)?.r
  const saldoReserva = reserva.dados?.reserva?.saldo ?? 0
  const totalGeral = totalCarteiras + saldoReserva
  const carteiraDaFolha = folha?.tipo === 'metas' ? carteiras.find((c) => c.bolso_id === folha.bolsoId) : undefined

  return (
    <main className="carteira investimentos">
      {/* 1. Quanto tem, quanto rende e onde está. */}
      <section className="heroi heroi-invest">
        <span>Total investido</span>
        <strong>{reaisInteiros(totalGeral)}</strong>
        {!rent.dados && <small>calculando a rentabilidade…</small>}
        {todos?.taxa_nominal !== null && todos?.taxa_nominal !== undefined && (
          <small>
            Os investimentos rendem <b>{pct(todos.taxa_nominal)} ao ano</b>
            {todos.inicio ? ` desde ${mesCurto(todos.inicio)}` : ''}
            {todos.taxa_real !== null ? `, ${pct(todos.taxa_real)} acima da inflação` : ''}
            {todos.ganho !== null ? ` · ganho de ${reaisInteiros(todos.ganho)}` : ''}
          </small>
        )}
        <Segmentos
          partes={[
            { nome: 'Reserva', valor: saldoReserva, serie: 3 },
            { nome: principal?.nome ?? 'Carteira principal', valor: principal?.valor_brl ?? 0, serie: 1 },
            {
              nome: satelites.length === 1 && !naoAlocados?.valor_brl ? satelites[0].nome : 'Satélites',
              valor: totalSatelites,
              serie: 2,
            },
            { nome: 'Previdência', valor: prevCarteira?.valor_brl ?? 0, serie: 4 },
          ]}
          formato={reais}
        />
      </section>

      {/* 2. Objetivos. */}
      <div className="grade-invest grade-objetivos">
        {/* A rentabilidade leva uns segundos (taxa interna de retorno de todo o histórico):
            o cartão já ocupa o lugar enquanto isso, para a página não pular. */}
        {rent.dados ? (
          <Aposentadoria dados={rent.dados} podeEditar={podeEditar} onSalvo={rent.recarregar} />
        ) : (
          <Cartao titulo="Aposentadoria" classe="cartao-objetivo carregando">
            <p className="vazio">Calculando…</p>
          </Cartao>
        )}
        {reserva.dados && (
          <Reserva
            dados={reserva.dados}
            podeEditar={podeEditar}
            onMudou={(m) => {
              reserva.recarregar()
              avisar(m)
            }}
          />
        )}
      </div>

      {/* Projeção da aposentadoria até a data alvo. */}
      {rent.dados?.objetivos.map((o) => <ProjecaoObjetivo key={o.objetivo_id} objetivo={o} />)}

      {/* 3. Rentabilidade. */}
      {rent.dados ? (
        <TabelaRentabilidade dados={rent.dados} />
      ) : (
        <Cartao titulo="Rentabilidade desde o início" classe="carregando">
          <p className="vazio">Calculando…</p>
        </Cartao>
      )}

      {/* 4. Carteiras à esquerda (distribuição, principal, satélites) e aporte,
          ferramentas e previdência à direita. No celular, uma lista só: distribuição,
          principal, aporte, ferramentas, previdência e satélites. */}
      <div className="grade-carteira">
        <div className="coluna-carteiras">
          <MetaReal
            titulo="Carteiras · meta × real"
            total={totalCarteiras}
            blocos={distribuicao}
            classe="area-distribuicao"
            rotuloItens="blocos"
            onAbrirItem={abrirAtivo}
            onEditarMetas={podeEditar ? () => setFolha({ tipo: 'carteiras' }) : undefined}
            rotuloEditar="Gerir carteiras"
            rodape={<p className="origem">Pesos sobre o total das carteiras e da previdência, sem a reserva.</p>}
          />

          {principal && (
            <MetaReal
              titulo={`${principal.nome} · meta × real`}
              total={principal.valor_brl}
              blocos={agruparBlocos(alocacaoDe(principal.bolso_id).filter(visivel))}
              classe="area-principal"
              onAbrirItem={abrirAtivo}
              onEditarMetas={podeEditar ? () => setFolha({ tipo: 'metas', bolsoId: principal.bolso_id }) : undefined}
              rodape={
                dados?.cambio && (
                  <p className="origem">
                    Dólar a {num(dados.cambio.usd_brl)} em {nomeDoDia(dados.cambio.data)}. Pesos sobre a carteira.
                  </p>
                )
              }
            />
          )}

          {satelites.map((s) => {
            const ativos = alocacaoDe(s.bolso_id).filter(visivel)
            return (
              <MetaReal
                key={s.bolso_id}
                titulo={`${s.nome} · meta × real`}
                total={s.valor_brl}
                blocos={agruparBlocos(ativos)}
                classe="area-satelite"
                onAbrirItem={abrirAtivo}
                vazio={ativos.length === 0 ? 'Nenhum ativo ainda: mova ativos para cá em "Editar metas" de outra carteira.' : undefined}
                onEditarMetas={podeEditar ? () => setFolha({ tipo: 'metas', bolsoId: s.bolso_id }) : undefined}
                rodape={<p className="origem">Pesos sobre a carteira.</p>}
              />
            )
          })}
        </div>

        <div className="coluna-lateral">
          {dados && (
            <AporteDoMes
              key={versao}
              carteiras={ativosParaAporte}
              total={totalCarteiras}
              cambio={dados.cambio?.usd_brl ?? null}
              semPreco={semPreco.map((a) => a.ticker)}
            />
          )}

          {podeEditar && (
            <div className="acoes-carteira">
              <button type="button" className="secundario" onClick={() => setFolha({ tipo: 'precos' })}>
                Atualizar preços
              </button>
              <button type="button" className="secundario" onClick={() => setFolha({ tipo: 'operacao' })}>
                Registrar operação
              </button>
            </div>
          )}

          {previdencia.length > 0 && (
            <Cartao titulo="Previdência" extra={reaisInteiros(prevCarteira?.valor_brl ?? 0)} classe="cartao-previdencia">
              <ul className="lista-painel">
                {previdencia.map((a) => {
                  const ganho = a.valor_brl === null ? null : a.valor_brl - a.custo_brl
                  return (
                    <li key={a.ativo_id}>
                      <button
                        type="button"
                        className="linha-previdencia abre-ficha"
                        title={`Abrir ${a.ticker}`}
                        onClick={() => setFolha({ tipo: 'ativo', ativoId: a.ativo_id })}
                      >
                        <span className="linha-painel">
                          <span>{a.ticker}</span>
                          <span>{a.valor_brl === null ? 'sem saldo' : reaisInteiros(a.valor_brl)}</span>
                        </span>
                        <small className="sub">
                          aportado {reaisInteiros(a.custo_brl)}
                          {ganho !== null && a.custo_brl > 0 ? ` · ganho ${reaisInteiros(ganho)} (${pct(ganho / a.custo_brl)})` : ''}
                        </small>
                      </button>
                    </li>
                  )
                })}
              </ul>
            </Cartao>
          )}
        </div>
      </div>

      {aviso && (
        <p className="aviso" role="status">
          {aviso}
        </p>
      )}

      {folha?.tipo === 'precos' && dados && (
        <FolhaPrecos
          ativos={todosOsAtivos.map((a) => ({ id: a.ativo_id, ticker: a.ticker, moeda: a.moeda, preco: a.preco, saldo: a.saldo }))}
          cambio={dados.cambio?.usd_brl ?? null}
          onFechar={() => setFolha(null)}
          onSalvo={() => salvo('Preços atualizados.')}
        />
      )}
      {folha?.tipo === 'operacao' && dados && (
        <FolhaOperacao
          ativos={todosOsAtivos.map((a) => ({ id: a.ativo_id, ticker: a.ticker, saldo: a.saldo }))}
          onFechar={() => setFolha(null)}
          onSalvo={() => salvo('Operação registrada.')}
        />
      )}
      {folha?.tipo === 'carteiras' && dados && (
        <FolhaCarteiras
          carteiras={carteiras}
          ativosPorCarteira={Object.fromEntries(carteiras.map((c) => [c.bolso_id, alocacaoDe(c.bolso_id).filter(visivel).length]))}
          onAlocar={() => naoAlocados && setFolha({ tipo: 'metas', bolsoId: naoAlocados.bolso_id, voltar: true })}
          onFechar={() => setFolha(null)}
          onSalvo={salvo}
        />
      )}
      {folha?.tipo === 'metas' && dados && carteiraDaFolha && (
        <FolhaMetas
          carteira={carteiraDaFolha}
          blocos={dados.blocos.filter((b) => b.bolso_id === carteiraDaFolha.bolso_id)}
          ativos={alocacaoDe(carteiraDaFolha.bolso_id).filter(
            // Ativo sem posição e sem meta continua na lista enquanto estiver num bloco.
            (a) => visivel(a) || a.bloco_id !== null || carteiraDaFolha.tipo === 'nao_alocados',
          )}
          destinos={carteiras.filter((c) => c.bolso_id !== carteiraDaFolha.bolso_id)}
          onVoltar={folha.voltar ? () => setFolha({ tipo: 'carteiras' }) : undefined}
          onFechar={() => setFolha(null)}
          onSalvo={salvo}
        />
      )}
      {folha?.tipo === 'ativo' && dados && (
        <FolhaAtivo
          key={folha.ativoId}
          ativoId={folha.ativoId}
          carteiras={carteiras.filter((c) => c.tipo === 'carteira_principal' || c.tipo === 'carteira_satelite')}
          blocos={dados.blocos}
          podeEditar={podeEditar}
          onFechar={() => setFolha(null)}
          onSalvo={salvo}
        />
      )}
    </main>
  )
}

/**
 * Aporte do mês: o valor se divide entre as carteiras para chegar mais perto da meta
 * de cada uma (sugestao_aporte_carteiras), num ativo por carteira — o mais abaixo da
 * meta dela. Ativo e peso de cada linha se mudam; dá para tirar e pôr linhas. O valor
 * de cada linha é o aporte × peso ÷ soma dos pesos, e embaixo fica como as carteiras
 * ficam depois.
 */
type LinhaAporte = { chave: string; bolso_id: number; ativo_id: number | null; peso: string }
type SugestaoCarteira = { bolso_id: number; sugerido_brl: number; ativo_id: number | null }

function AporteDoMes({
  carteiras,
  total,
  cambio,
  semPreco,
}: {
  carteiras: { carteira: CarteiraReal; ativos: Alocacao[] }[]
  total: number
  cambio: number | null
  semPreco: string[]
}) {
  const [aporte, setAporte] = useState<number | null>(null) // centavos
  const [linhas, setLinhas] = useState<LinhaAporte[] | null>(null)
  const [proxima, setProxima] = useState(0)

  const ativoPorId = new Map(carteiras.flatMap((c) => c.ativos.map((a) => [a.ativo_id, { ...a, carteira: c.carteira }])))

  async function sugerir() {
    if (!aporte) return
    const { data } = await supabase.rpc('sugestao_aporte_carteiras', { p_valor: aporte / 100 })
    const sugestao = ((data ?? []) as SugestaoCarteira[]).filter((s) => s.sugerido_brl > 0)
    setLinhas(
      sugestao.map((s, i) => ({
        chave: `s${i}`,
        bolso_id: s.bolso_id,
        ativo_id: s.ativo_id,
        peso: (Math.round((s.sugerido_brl / (aporte / 100)) * 10000) / 100).toString().replace('.', ','),
      })),
    )
  }

  const valor = (aporte ?? 0) / 100
  const pesos = (linhas ?? []).map((l) => Math.max(paraNumero(l.peso) ?? 0, 0))
  const somaPesos = pesos.reduce((s, p) => s + p, 0)
  const valorDa = (i: number) => (somaPesos > 0 ? (valor * pesos[i]) / somaPesos : 0)

  function mudar(chave: string, m: Partial<LinhaAporte>) {
    setLinhas((ls) => (ls ?? []).map((l) => (l.chave === chave ? { ...l, ...m } : l)))
  }

  // Como cada carteira fica depois do aporte.
  const depois = carteiras
    .filter((c) => c.carteira.peso_meta > 0 || c.carteira.valor_brl > 0)
    .map(({ carteira }) => {
      const entra = (linhas ?? []).reduce((s, l, i) => s + (l.bolso_id === carteira.bolso_id ? valorDa(i) : 0), 0)
      return { carteira, entra, peso: total + valor > 0 ? (carteira.valor_brl + entra) / (total + valor) : 0 }
    })

  return (
    <Cartao titulo="Aporte do mês" classe="cartao-aporte">
      <p className="origem">
        O valor se divide entre as carteiras para chegar mais perto da meta de cada uma, num ativo por carteira, sem vender
        nada. Ativo e peso de cada linha se mudam.
      </p>
      <div className="campo-valor">
        <span>R$</span>
        <input
          inputMode="numeric"
          placeholder="0,00"
          value={aporte ? centavosTexto(aporte) : ''}
          onChange={(e) => {
            const lido = lerDigitado(e.target.value)
            if (lido) {
              setAporte(lido.centavos)
              setLinhas(null)
            }
          }}
          aria-label="Valor do aporte"
        />
      </div>
      <button type="button" className="principal" disabled={!aporte} onClick={sugerir}>
        Sugerir
      </button>
      {linhas && (
        <>
          <ul className="linhas-aporte">
            {linhas.length === 0 && <li className="origem">Nada a sugerir: defina as metas em "Gerir carteiras".</li>}
            {linhas.map((l, i) => {
              const a = l.ativo_id === null ? undefined : ativoPorId.get(l.ativo_id)
              const nomeCarteira = (a?.carteira ?? carteiras.find((c) => c.carteira.bolso_id === l.bolso_id)?.carteira)?.nome
              const v = valorDa(i)
              const cotas =
                a && a.preco && a.carteira.tipo !== 'previdencia'
                  ? v / (a.preco * (a.moeda === 'USD' ? (cambio ?? 0) : 1))
                  : null
              return (
                <li key={l.chave}>
                  <small className="carteira-linha">{nomeCarteira}</small>
                  <div className="linha-aporte">
                    <select
                      value={l.ativo_id ?? ''}
                      onChange={(e) => {
                        const id = Number(e.target.value)
                        mudar(l.chave, { ativo_id: id, bolso_id: ativoPorId.get(id)?.carteira.bolso_id ?? l.bolso_id })
                      }}
                      aria-label="Ativo"
                    >
                      {l.ativo_id === null && <option value="">Escolha o ativo</option>}
                      {carteiras
                        .filter((c) => c.ativos.length > 0)
                        .map((c) => (
                          <optgroup key={c.carteira.bolso_id} label={c.carteira.nome}>
                            {c.ativos.map((x) => (
                              <option key={x.ativo_id} value={x.ativo_id}>
                                {x.ticker}
                              </option>
                            ))}
                          </optgroup>
                        ))}
                    </select>
                    <button
                      type="button"
                      className="link tirar"
                      aria-label="Tirar linha"
                      onClick={() => setLinhas((ls) => (ls ?? []).filter((x) => x.chave !== l.chave))}
                    >
                      ×
                    </button>
                  </div>
                  <div className="peso-valor">
                    <label className="peso-aporte">
                      <input
                        inputMode="decimal"
                        value={l.peso}
                        onChange={(e) => mudar(l.chave, { peso: e.target.value })}
                        aria-label={`Peso de ${a?.ticker ?? 'linha'} no aporte (%)`}
                      />
                      %
                    </label>
                    <small className="valor-linha">
                      {reaisInteiros(v)}
                      {cotas !== null && ` ≈ ${num(cotas)} cotas`}
                    </small>
                  </div>
                </li>
              )
            })}
          </ul>
          <div className="pe-aporte">
            <button
              type="button"
              className="link"
              onClick={() => {
                setLinhas((ls) => [
                  ...(ls ?? []),
                  { chave: `n${proxima}`, bolso_id: carteiras[0]?.carteira.bolso_id ?? 0, ativo_id: null, peso: '0' },
                ])
                setProxima((n) => n + 1)
              }}
            >
              + outro ativo
            </button>
            {linhas.length > 0 && Math.abs(somaPesos - 100) > 0.05 && (
              <small>
                Pesos somam {somaPesos.toFixed(1).replace('.', ',')}%: os valores seguem a proporção.
              </small>
            )}
          </div>
          {linhas.length > 0 && (
            <div className="depois-aporte">
              <small>Depois do aporte</small>
              <ul>
                {depois.map(({ carteira, peso }) => (
                  <li key={carteira.bolso_id}>
                    <span>{carteira.nome}</span>
                    <span>
                      {pct(carteira.peso_real ?? 0)} → <strong>{pct(peso)}</strong> <small>meta {pct(carteira.peso_meta)}</small>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
      {semPreco.length > 0 && (
        <p className="origem">Sem preço: {semPreco.join(', ')}. A sugestão trata esses como zerados.</p>
      )}
    </Cartao>
  )
}

/**
 * Gerir carteiras: a principal e a previdência ficam; satélites se criam, renomeiam
 * e apagam. O peso de cada uma no total das carteiras soma 100%. Apagar manda os
 * ativos para "Não alocados" (oculta), de onde se movem para outra carteira.
 */
type LinhaCarteira = { chave: string; id: number | null; nome: string; tipo: TipoCarteira; peso: string; real: number | null }

function FolhaCarteiras({
  carteiras,
  ativosPorCarteira,
  onAlocar,
  onFechar,
  onSalvo,
}: {
  carteiras: CarteiraReal[]
  ativosPorCarteira: Record<number, number>
  onAlocar: () => void
  onFechar: () => void
  onSalvo: (mensagem: string) => void
}) {
  const [linhas, setLinhas] = useState<LinhaCarteira[]>(() =>
    carteiras
      .filter((c) => c.tipo !== 'nao_alocados')
      .map((c) => ({
        chave: `c${c.bolso_id}`,
        id: c.bolso_id,
        nome: c.nome,
        tipo: c.tipo,
        peso: pctTexto(c.peso_meta),
        real: c.peso_real,
      })),
  )
  const [apagando, setApagando] = useState<string | null>(null)
  const [proxima, setProxima] = useState(0)
  const [focar, setFocar] = useState<string | null>(null)
  const [erro, setErro] = useState<string | null>(null)
  const naoAlocados = carteiras.find((c) => c.tipo === 'nao_alocados')
  const qtdNaoAlocados = naoAlocados ? (ativosPorCarteira[naoAlocados.bolso_id] ?? 0) : 0

  const soma = linhas.reduce((s, l) => s + (paraNumero(l.peso) ?? 0), 0)
  const mudar = (chave: string, m: Partial<LinhaCarteira>) =>
    setLinhas((ls) => ls.map((l) => (l.chave === chave ? { ...l, ...m } : l)))

  // Satélites depois da principal, antes da previdência.
  const ordenadas = [...linhas].sort(
    (a, b) => ordemTipo(a.tipo) - ordemTipo(b.tipo) || (a.id ?? Infinity) - (b.id ?? Infinity),
  )

  async function salvar() {
    setErro(null)
    if (linhas.some((l) => l.tipo === 'carteira_satelite' && !l.nome.trim())) return setErro('Dê um nome a cada carteira.')
    const nomes = linhas.map((l) => l.nome.trim().toLowerCase())
    if (new Set(nomes).size !== nomes.length) return setErro('Duas carteiras com o mesmo nome.')
    if (Math.abs(soma - 100) > 0.05) return setErro(`As carteiras somam ${soma.toFixed(1).replace('.', ',')}%: precisam somar 100%.`)
    const { error } = await supabase.rpc('salvar_carteiras', {
      p_carteiras: linhas.map((l) => ({ id: l.id, nome: l.nome.trim(), peso: (paraNumero(l.peso) ?? 0) / 100 })),
    })
    if (error) setErro(error.message.includes('bolso_nome_key') ? 'Já existe um bolso com esse nome.' : 'Não foi possível salvar.')
    else onSalvo('Carteiras salvas.')
  }

  async function apagar(l: LinhaCarteira) {
    if (l.id === null) {
      setLinhas((ls) => ls.filter((x) => x.chave !== l.chave))
      setApagando(null)
      return
    }
    const { error } = await supabase.rpc('apagar_carteira', { p_bolso_id: l.id })
    if (error) setErro('Não foi possível apagar.')
    else onSalvo(`${l.nome} apagada.`)
  }

  return (
    <Folha titulo="Gerir carteiras" onFechar={onFechar}>
      <p className="origem">
        Quanto de tudo o que está nas carteiras e na previdência deve ficar em cada uma (somam 100%). A principal e a
        previdência são fixas; satélites você cria, renomeia e apaga.
      </p>
      <ul className="lista-carteiras">
        {ordenadas.map((l) => (
          <li key={l.chave} className="cartao-cadastro">
            <div className="linha-carteira">
              {l.tipo === 'carteira_satelite' ? (
                <input
                  className="campo"
                  value={l.nome}
                  placeholder="Nome da carteira"
                  autoFocus={focar === l.chave}
                  onChange={(e) => mudar(l.chave, { nome: e.target.value })}
                  aria-label="Nome da carteira"
                />
              ) : (
                <span className="nome-fixo">
                  {l.nome}
                  <small>{l.tipo === 'carteira_principal' ? 'principal' : 'previdência'}</small>
                </span>
              )}
              <label className="peso-carteira">
                <input
                  className="campo"
                  inputMode="decimal"
                  value={l.peso}
                  onChange={(e) => mudar(l.chave, { peso: e.target.value })}
                  aria-label={`Meta de ${l.nome || 'carteira nova'} (%)`}
                />
                %
              </label>
            </div>
            <div className="pe-carteira">
              <small>
                {l.id === null
                  ? 'nova'
                  : `hoje ${pct(l.real ?? 0)} · ${ativosPorCarteira[l.id] ?? 0} ${(ativosPorCarteira[l.id] ?? 0) === 1 ? 'ativo' : 'ativos'}`}
              </small>
              {l.tipo === 'carteira_satelite' && apagando !== l.chave && (
                <button type="button" className="link perigo-link" onClick={() => setApagando(l.chave)}>
                  Apagar…
                </button>
              )}
            </div>
            {apagando === l.chave && (
              <div className="confirmar-apagar">
                <p>
                  {l.id === null
                    ? 'Tirar esta carteira nova?'
                    : `Apagar ${l.nome}? ${
                        (ativosPorCarteira[l.id] ?? 0) > 0
                          ? ativosPorCarteira[l.id] === 1
                            ? 'O ativo dela vai para Não alocados, com o histórico, e de lá você o move para outra carteira. '
                            : `Os ${ativosPorCarteira[l.id]} ativos dela vão para Não alocados, com o histórico, e de lá você os move para outra carteira. `
                          : ''
                      }A meta dela passa para a principal.`}
                </p>
                <div className="botoes-cenario">
                  <button type="button" className="perigo" onClick={() => apagar(l)}>
                    {l.id === null ? 'Tirar' : 'Apagar carteira'}
                  </button>
                  <button type="button" className="secundario" onClick={() => setApagando(null)}>
                    Cancelar
                  </button>
                </div>
              </div>
            )}
          </li>
        ))}
      </ul>
      <button
        type="button"
        className="link adicionar-carteira"
        onClick={() => {
          const chave = `n${proxima}`
          setLinhas((ls) => [...ls, { chave, id: null, nome: '', tipo: 'carteira_satelite', peso: '0', real: null }])
          setProxima((n) => n + 1)
          setFocar(chave)
        }}
      >
        + nova carteira satélite
      </button>
      {qtdNaoAlocados > 0 && naoAlocados && (
        <div className="cartao-cadastro nao-alocados">
          <span>
            <strong>Não alocados</strong>{' '}
            <small>
              {qtdNaoAlocados} {qtdNaoAlocados === 1 ? 'ativo' : 'ativos'} · {reaisInteiros(naoAlocados.valor_brl)}
            </small>
          </span>
          <button type="button" className="link" onClick={onAlocar}>
            Mover para carteiras…
          </button>
        </div>
      )}
      <p className="total-orc">
        Carteiras <strong>{soma.toFixed(1).replace('.', ',')}%</strong>
      </p>
      {erro && <p className="erro">{erro}</p>}
      <button type="button" className="principal" onClick={salvar}>
        Salvar carteiras
      </button>
    </Folha>
  )
}

const ordemTipo = (t: TipoCarteira) =>
  ({ carteira_principal: 0, carteira_satelite: 1, previdencia: 2, nao_alocados: 3 })[t]

function Folha({ titulo, onFechar, children }: { titulo: string; onFechar: () => void; children: ReactNode }) {
  return (
    <div className="folha-fundo" role="dialog" aria-modal="true" aria-label={titulo}>
      <div className="folha">
        <header>
          <h2>{titulo}</h2>
          <button type="button" className="fechar" aria-label="Fechar" onClick={onFechar}>
            ×
          </button>
        </header>
        {children}
      </div>
    </div>
  )
}

const texto = (v: number | null, casas = 2) => (v === null ? '' : v.toFixed(casas).replace('.', ','))

function FolhaPrecos({
  ativos,
  cambio,
  onFechar,
  onSalvo,
}: {
  ativos: { id: number; ticker: string; moeda: string; preco: number | null; saldo: boolean }[]
  cambio: number | null
  onFechar: () => void
  onSalvo: () => void
}) {
  const [precos, setPrecos] = useState<Record<number, string>>(
    Object.fromEntries(ativos.map((a) => [a.id, texto(a.preco, a.preco !== null && a.preco < 10 ? 4 : 2)])),
  )
  const [usd, setUsd] = useState(texto(cambio, 4))
  const [erro, setErro] = useState<string | null>(null)
  // Preços trazidos da bolsa (B3 pela brapi, EUA pelo Yahoo); digitar por cima volta a
  // ser manual.
  const [daBolsa, setDaBolsa] = useState<Map<number, 'brapi' | 'yahoo'>>(() => new Map())
  const [buscando, setBuscando] = useState(false)
  const [nota, setNota] = useState<string | null>(null)
  const naBolsa = ativos.filter((a) => !a.saldo)

  async function buscarPrecos() {
    setBuscando(true)
    setNota(null)
    const emReais = naBolsa.filter((a) => a.moeda === 'BRL')
    const emDolar = naBolsa.filter((a) => a.moeda === 'USD')
    const [b3, eua] = await Promise.allSettled([
      emReais.length ? precosDaBolsa() : Promise.resolve(new Map<string, number>()),
      precosDosEua(emDolar.map((a) => a.ticker.toUpperCase())),
    ])
    const achados = new Map<number, { preco: number; fonte: 'brapi' | 'yahoo' }>()
    if (b3.status === 'fulfilled')
      for (const a of emReais) {
        const v = b3.value.get(a.ticker.toUpperCase())
        if (v) achados.set(a.id, { preco: v, fonte: 'brapi' })
      }
    if (eua.status === 'fulfilled')
      for (const a of emDolar) {
        const v = eua.value.get(a.ticker.toUpperCase())
        if (v) achados.set(a.id, { preco: v, fonte: 'yahoo' })
      }
    setPrecos((p) => {
      const n = { ...p }
      for (const [id, { preco }] of achados) n[id] = texto(preco, preco < 10 ? 4 : 2)
      return n
    })
    setDaBolsa(new Map([...achados].map(([id, x]) => [id, x.fonte])))
    const conta = (f: 'brapi' | 'yahoo') => [...achados.values()].filter((x) => x.fonte === f).length
    const fora = naBolsa.length - achados.size
    const partes = [
      b3.status === 'rejected' ? 'a B3 não respondeu' : `${conta('brapi')} da B3`,
      emDolar.length === 0 ? null : eua.status === 'rejected' ? 'os EUA não responderam' : `${conta('yahoo')} dos EUA`,
    ].filter(Boolean)
    setNota(
      `Preços: ${partes.join(', ')} (último negócio, com atraso). ` +
        (fora > 0 ? `${fora} sem cotação na bolsa ${fora === 1 ? 'fica' : 'ficam'} à mão. ` : '') +
        'Confira e salve.',
    )
    setBuscando(false)
  }

  async function salvar() {
    const valores = ativos
      .map((a) => ({ ativo_id: a.id, preco: paraNumero(precos[a.id] ?? ''), fonte: daBolsa.get(a.id) ?? 'manual' }))
      .filter((v) => v.preco !== null && v.preco > 0 && v.preco !== ativos.find((a) => a.id === v.ativo_id)?.preco)
    const c = paraNumero(usd)
    const { error } = await supabase.rpc('gravar_cotacoes', {
      p_valores: valores,
      p_data: hojeISO(),
      p_usd_brl: c !== null && c !== cambio ? c : null,
    })
    if (error) setErro('Não foi possível salvar.')
    else onSalvo()
  }

  return (
    <Folha titulo="Atualizar preços" onFechar={onFechar}>
      <p className="origem">Preço de hoje na moeda de cada ativo. O dólar vem do Banco Central; mude só se quiser outro.</p>
      {naBolsa.length > 0 && (
        <button type="button" className="secundario" onClick={buscarPrecos} disabled={buscando}>
          {buscando ? 'Buscando…' : 'Buscar preços na bolsa (B3 e EUA)'}
        </button>
      )}
      {nota && <p className="origem">{nota}</p>}
      <label className="campo-rotulado">
        Dólar (R$)
        <input className="campo" inputMode="decimal" value={usd} onChange={(e) => setUsd(e.target.value)} />
      </label>
      <ul className="detalhe-orc">
        {ativos.map((a) => (
          <li key={a.id}>
            <span className="texto">
              <span className="nome">{a.ticker}</span>
              <span className="detalhe">
                {a.saldo ? 'saldo em R$' : a.moeda === 'USD' ? 'em US$' : 'em R$'}
                {daBolsa.has(a.id) && (daBolsa.get(a.id) === 'yahoo' ? ' · dos EUA' : ' · da B3')}
              </span>
            </span>
            <input
              className="campo"
              inputMode="decimal"
              value={precos[a.id] ?? ''}
              onChange={(e) => {
                setPrecos((p) => ({ ...p, [a.id]: e.target.value }))
                setDaBolsa((d) => {
                  if (!d.has(a.id)) return d
                  const n = new Map(d)
                  n.delete(a.id)
                  return n
                })
              }}
              aria-label={`Preço de ${a.ticker}`}
            />
          </li>
        ))}
      </ul>
      {erro && <p className="erro">{erro}</p>}
      <button type="button" className="principal" onClick={salvar}>
        Salvar preços
      </button>
    </Folha>
  )
}

const TIPOS = { compra: 'Compra', venda: 'Venda', provento: 'Provento', ajuste: 'Desdobramento ou ajuste' } as const

function FolhaOperacao({
  ativos,
  onFechar,
  onSalvo,
}: {
  ativos: { id: number; ticker: string; saldo: boolean }[]
  onFechar: () => void
  onSalvo: () => void
}) {
  const [ativoId, setAtivoId] = useState<number | null>(ativos[0]?.id ?? null)
  const [tipo, setTipo] = useState<keyof typeof TIPOS>('compra')
  const [data, setData] = useState(hojeISO())
  const [quantidade, setQuantidade] = useState('')
  const [valor, setValor] = useState('')
  const [erro, setErro] = useState<string | null>(null)

  // Previdência é "1 posição": contribuição e resgate mexem só no valor.
  const porSaldo = ativos.find((a) => a.id === ativoId)?.saldo ?? false

  async function salvar() {
    setErro(null)
    const q = tipo === 'provento' || (porSaldo && tipo !== 'ajuste') ? 0 : paraNumero(quantidade)
    const v = tipo === 'ajuste' ? 0 : paraNumero(valor)
    if (ativoId === null) return setErro('Escolha o ativo.')
    if (q === null || (tipo !== 'provento' && !porSaldo && q === 0)) return setErro('Quantidade inválida.')
    if (tipo !== 'ajuste' && q !== null && q < 0) return setErro('Quantidade positiva; o tipo diz o sentido.')
    if (v === null || v < 0 || (tipo !== 'ajuste' && v === 0)) return setErro('Valor inválido.')
    const { error } = await supabase
      .from('movimentacao')
      .insert({ ativo_id: ativoId, tipo, data, quantidade: q, valor_brl: v, origem: 'manual' })
    if (error) setErro('Não foi possível registrar.')
    else onSalvo()
  }

  return (
    <Folha titulo="Registrar operação" onFechar={onFechar}>
      <div className="fichas">
        {(Object.keys(TIPOS) as (keyof typeof TIPOS)[]).map((t) => (
          <button key={t} type="button" className={tipo === t ? 'ativo' : undefined} onClick={() => setTipo(t)}>
            {TIPOS[t]}
          </button>
        ))}
      </div>
      <div className="linha-dupla">
        <label>
          Ativo
          <select value={ativoId ?? ''} onChange={(e) => setAtivoId(Number(e.target.value))}>
            {ativos.map((a) => (
              <option key={a.id} value={a.id}>
                {a.ticker}
              </option>
            ))}
          </select>
        </label>
        <label>
          Data
          <input type="date" value={data} onChange={(e) => setData(e.target.value)} />
        </label>
      </div>
      <div className="linha-dupla">
        {tipo !== 'provento' && !(porSaldo && tipo !== 'ajuste') && (
          <label>
            {tipo === 'ajuste' ? 'Cotas a mais (ou a menos, com −)' : 'Quantidade'}
            <input inputMode="decimal" value={quantidade} onChange={(e) => setQuantidade(e.target.value)} />
          </label>
        )}
        {tipo !== 'ajuste' && (
          <label>
            {tipo === 'provento' ? 'Valor recebido (R$)' : 'Valor total com taxas (R$)'}
            <input inputMode="decimal" value={valor} onChange={(e) => setValor(e.target.value)} />
          </label>
        )}
      </div>
      <p className="origem">
        {porSaldo
          ? 'Previdência: informe só o valor da contribuição ou do resgate; o saldo se atualiza em "Atualizar preços".'
          : 'Em ativo em dólar, informe o total em reais (o que saiu ou entrou na conta).'}
      </p>
      {erro && <p className="erro">{erro}</p>}
      <button type="button" className="principal" onClick={salvar}>
        Registrar
      </button>
    </Folha>
  )
}

/**
 * Blocos e metas de uma carteira: cada bloco com nome e peso na carteira e cada ativo
 * com o peso dentro do bloco (os dois somam 100%, ou ficam zerados). Ativos mudam de
 * bloco arrastando pela alça ou tocando no nome (que também manda para outra
 * carteira); "+ ativo" põe na meta um ativo que ainda não se tem. O cabeçalho de cada
 * bloco ordena por nome ou peso. Em "Não alocados" só se move. Grava tudo de uma vez
 * (salvar_metas_carteira).
 */
type BlocoEditado = { chave: string; id: number | null; nome: string; peso: string }
type AtivoEditado = { destino: string; peso: string } // destino: chave do bloco, '' (sem bloco) ou 'c<bolso_id>'
type Arrasto = { id: number; ticker: string; x: number; y: number; alvo: string | null }
type Ordem = { campo: 'ticker' | 'peso'; desc: boolean }

function FolhaMetas({
  carteira,
  blocos,
  ativos,
  destinos,
  onVoltar,
  onFechar,
  onSalvo,
}: {
  carteira: CarteiraReal
  blocos: Bloco[]
  ativos: Alocacao[]
  destinos: CarteiraReal[]
  onVoltar?: () => void
  onFechar: () => void
  onSalvo: (mensagem: string) => void
}) {
  const soMover = carteira.tipo === 'nao_alocados'
  const [editados, setEditados] = useState<BlocoEditado[]>(() =>
    [...blocos]
      .sort((a, b) => a.ordem - b.ordem || a.id - b.id)
      .map((b) => ({ chave: String(b.id), id: b.id, nome: b.nome, peso: pctTexto(b.peso_meta) })),
  )
  const [porAtivo, setPorAtivo] = useState<Record<number, AtivoEditado>>(() =>
    Object.fromEntries(ativos.map((a) => [a.ativo_id, { destino: a.bloco_id === null ? '' : String(a.bloco_id), peso: '' }])),
  )
  const [carregado, setCarregado] = useState(false)
  const [proxima, setProxima] = useState(0)
  const [focar, setFocar] = useState<string | null>(null)
  const [erro, setErro] = useState<string | null>(null)
  // Ativos novos (ainda sem posição), com id negativo até salvar.
  const [novos, setNovos] = useState<Alocacao[]>([])
  const [novoEm, setNovoEm] = useState<string | null>(null)
  const [tickerNovo, setTickerNovo] = useState('')
  const [moedaNovo, setMoedaNovo] = useState<'BRL' | 'USD'>('BRL')
  const [erroNovo, setErroNovo] = useState<string | null>(null)
  // Busca enquanto se digita (B3 em reais, EUA em dólar); o escolhido traz nome e preço.
  const [sugestoes, setSugestoes] = useState<AtivoBolsa[]>([])
  const [escolhido, setEscolhido] = useState<AtivoBolsa | null>(null)
  const [extrasNovos, setExtrasNovos] = useState<
    Record<number, { nome: string; grupo: string; preco: number | null; fonte: 'brapi' | 'yahoo' }>
  >({})
  const [aberto, setAberto] = useState<number | null>(null)
  const [arrasto, setArrasto] = useState<Arrasto | null>(null)
  const ponteiro = useRef<{ y: number; folha: Element | null }>({ y: 0, folha: null })
  // Ordem pedida no cabeçalho: fixada no clique, para a lista não pular enquanto se digita.
  const [ordem, setOrdem] = useState<Ordem | null>(null)
  const [ranking, setRanking] = useState<number[] | null>(null)
  const todos = useMemo(() => [...ativos, ...novos], [ativos, novos])

  const buscaNovo = tickerNovo.trim().toUpperCase()
  const buscarSugestoes = novoEm !== null && buscaNovo.length >= 2 && escolhido?.ticker !== buscaNovo
  const sugestoesVisiveis = buscarSugestoes ? sugestoes : []
  useEffect(() => {
    const q = tickerNovo.trim().toUpperCase()
    if (novoEm === null || q.length < 2 || escolhido?.ticker === q) return
    const ctrl = new AbortController()
    const t = setTimeout(() => {
      ;(moedaNovo === 'BRL' ? buscarNaBolsa(q, ctrl.signal) : buscarNosEua(tickerNovo, ctrl.signal))
        .then(setSugestoes)
        .catch(() => setSugestoes([]))
    }, 300)
    return () => {
      clearTimeout(t)
      ctrl.abort()
    }
  }, [tickerNovo, novoEm, moedaNovo, escolhido])

  // Arrastando perto da borda da folha, ela rola sozinha.
  useEffect(() => {
    if (!arrasto) return
    const t = setInterval(() => {
      const { y, folha } = ponteiro.current
      if (!folha) return
      const r = folha.getBoundingClientRect()
      if (y < r.top + 70) folha.scrollTop -= 14
      else if (y > r.bottom - 70) folha.scrollTop += 14
    }, 30)
    return () => clearInterval(t)
  }, [arrasto])

  // Os pesos vêm uma vez ao abrir (a lista de ativos é a mesma enquanto a folha está aberta).
  const idsAtivos = ativos.map((a) => a.ativo_id).join(',')
  useEffect(() => {
    let cancelado = false
    supabase
      .from('ativo')
      .select('id,peso_no_bloco')
      .in('id', idsAtivos.split(',').filter(Boolean).map(Number))
      .then(({ data }) => {
        if (cancelado) return
        setPorAtivo((p) => {
          const n = { ...p }
          for (const a of (data ?? []) as { id: number; peso_no_bloco: number | null }[]) {
            if (n[a.id]) n[a.id] = { ...n[a.id], peso: pctTexto(a.peso_no_bloco ?? 0) }
          }
          return n
        })
        setCarregado(true)
      })
    return () => {
      cancelado = true
    }
  }, [idsAtivos])

  const totalBlocos = editados.reduce((s, b) => s + (paraNumero(b.peso) ?? 0), 0)
  const mudarBloco = (chave: string, m: Partial<BlocoEditado>) =>
    setEditados((bs) => bs.map((b) => (b.chave === chave ? { ...b, ...m } : b)))
  const mudarAtivo = (id: number, m: Partial<AtivoEditado>) => setPorAtivo((p) => ({ ...p, [id]: { ...p[id], ...m } }))
  const posicaoNoRanking = (id: number) => {
    const i = ranking?.indexOf(id) ?? -1
    return i < 0 ? Infinity : i
  }
  const ativosEm = (destino: string) => {
    const lista = todos.filter((a) => porAtivo[a.ativo_id]?.destino === destino)
    return ranking ? lista.sort((x, y) => posicaoNoRanking(x.ativo_id) - posicaoNoRanking(y.ativo_id)) : lista
  }
  const saindo = todos.filter((a) => porAtivo[a.ativo_id]?.destino.startsWith('c'))

  function ordenar(campo: Ordem['campo']) {
    const nova: Ordem = { campo, desc: ordem?.campo === campo ? !ordem.desc : campo === 'peso' }
    const chave = (a: Alocacao) => (campo === 'peso' ? (paraNumero(porAtivo[a.ativo_id]?.peso ?? '') ?? 0) : 0)
    const sentido = nova.desc ? -1 : 1
    // Empate no peso: por nome, sempre de A a Z.
    const lista = [...todos].sort((x, y) =>
      campo === 'ticker'
        ? sentido * x.ticker.localeCompare(y.ticker, 'pt-BR')
        : sentido * (chave(x) - chave(y)) || x.ticker.localeCompare(y.ticker, 'pt-BR'),
    )
    setOrdem(nova)
    setRanking(lista.map((a) => a.ativo_id))
  }

  function adicionarAtivo(bloco: string) {
    setErroNovo(null)
    const ticker = tickerNovo.trim().toUpperCase()
    if (!ticker) return setErroNovo('Digite o ticker.')
    if (todos.some((a) => a.ticker.toUpperCase() === ticker)) return setErroNovo(`${ticker} já está nesta carteira.`)
    const id = -(novos.length + 1)
    const daBolsa = [escolhido, ...sugestoesVisiveis].find((x) => x?.ticker === ticker) ?? null
    if (daBolsa) {
      const eua = moedaNovo === 'USD'
      setExtrasNovos((x) => ({
        ...x,
        [id]: {
          nome: daBolsa.nome,
          grupo: (eua ? GRUPO_EUA : GRUPO_DO_TIPO)[daBolsa.tipo] ?? daBolsa.tipo,
          preco: daBolsa.preco,
          fonte: eua ? 'yahoo' : 'brapi',
        },
      }))
    }
    setNovos((n) => [
      ...n,
      {
        ativo_id: id,
        ticker,
        moeda: moedaNovo,
        bloco_id: null,
        bloco: null,
        bloco_ordem: null,
        quantidade: 0,
        preco: daBolsa?.preco ?? null,
        preco_em: null,
        valor_brl: null,
        custo_brl: 0,
        peso_real: null,
        peso_meta: 0,
      },
    ])
    setPorAtivo((p) => ({ ...p, [id]: { destino: bloco, peso: '0' } }))
    setTickerNovo('')
    setEscolhido(null)
    setSugestoes([])
    setNovoEm(null)
  }

  function tirarNovo(id: number) {
    setNovos((n) => n.filter((a) => a.ativo_id !== id))
    setPorAtivo((p) => {
      const n = { ...p }
      delete n[id]
      return n
    })
  }

  const alvoEm = (x: number, y: number) => {
    const el = document.elementFromPoint(x, y)?.closest('[data-bloco]')
    return el ? el.getAttribute('data-bloco') : null
  }
  const pesoDoBloco = (chave: string) => paraNumero(editados.find((b) => b.chave === chave)?.peso ?? '')
  const somaAtivos = (chave: string) => ativosEm(chave).reduce((t, a) => t + (paraNumero(porAtivo[a.ativo_id].peso) ?? 0), 0)
  /** Divide 100% igualmente entre os ativos do bloco; o último leva o arredondamento. */
  function dividirIgual(chave: string) {
    const lista = ativosEm(chave)
    if (lista.length === 0) return
    const parte = Math.floor(10000 / lista.length) / 100
    setPorAtivo((p) => {
      const n = { ...p }
      lista.forEach((a, i) => {
        const v = i === lista.length - 1 ? Math.round((100 - parte * (lista.length - 1)) * 100) / 100 : parte
        n[a.ativo_id] = { ...n[a.ativo_id], peso: String(v).replace('.', ',') }
      })
      return n
    })
  }

  async function salvar() {
    setErro(null)
    if (editados.some((b) => !b.nome.trim())) return setErro('Dê um nome a cada bloco.')
    const nomes = editados.map((b) => b.nome.trim().toLowerCase())
    if (new Set(nomes).size !== nomes.length) return setErro('Dois blocos com o mesmo nome.')
    if (totalBlocos > 0 && Math.abs(totalBlocos - 100) > 0.05)
      return setErro(`Os blocos somam ${totalBlocos.toFixed(1).replace('.', ',')}%: precisam somar 100% (ou ficar todos em zero).`)
    for (const b of editados) {
      const soma = somaAtivos(b.chave)
      if (soma > 0 && Math.abs(soma - 100) > 0.05)
        return setErro(
          `Os ativos de ${b.nome.trim()} somam ${soma.toFixed(1).replace('.', ',')}%: precisam somar 100% do bloco (ou ficar todos em zero).`,
        )
    }
    const { error } = await supabase.rpc('salvar_metas_carteira', {
      p_bolso_id: carteira.bolso_id,
      p_blocos: editados.map((b) => ({ id: b.id, chave: b.chave, nome: b.nome.trim(), peso: (paraNumero(b.peso) ?? 0) / 100 })),
      p_ativos: todos.map((a) => {
        const e = porAtivo[a.ativo_id]
        const fora = e.destino.startsWith('c')
        return {
          ativo_id: a.ativo_id > 0 ? a.ativo_id : null,
          ticker: a.ticker,
          moeda: a.moeda,
          nome: extrasNovos[a.ativo_id]?.nome ?? null,
          grupo: extrasNovos[a.ativo_id]?.grupo ?? null,
          preco_bolsa: extrasNovos[a.ativo_id]?.preco ?? null,
          fonte_preco: extrasNovos[a.ativo_id]?.fonte ?? null,
          bloco: fora || e.destino === '' ? null : e.destino,
          peso: (paraNumero(e.peso) ?? 0) / 100,
          bolso_id: fora ? Number(e.destino.slice(1)) : carteira.bolso_id,
        }
      }),
    })
    if (error) setErro(error.message.includes('já está em') ? error.message : 'Não foi possível salvar.')
    else onSalvo(soMover ? 'Ativos movidos.' : novos.length > 0 ? 'Metas salvas, com os ativos novos.' : 'Metas salvas.')
  }

  /** Campo de destino: outro bloco, sem bloco ou (ativo que já existe) outra carteira. */
  function campoDestino(a: Alocacao, e: AtivoEditado) {
    return (
      <select
        value={e.destino}
        onChange={(ev) => {
          mudarAtivo(a.ativo_id, { destino: ev.target.value })
          setAberto(null)
        }}
        aria-label={`Bloco de ${a.ticker}`}
      >
        {!soMover && (
          <optgroup label="Bloco">
            {editados.map((b) => (
              <option key={b.chave} value={b.chave}>
                {b.nome.trim() || 'Bloco sem nome'}
              </option>
            ))}
            <option value="">Sem bloco</option>
          </optgroup>
        )}
        {soMover && <option value="">Fica aqui</option>}
        {a.ativo_id > 0 && (
          <optgroup label="Mover para a carteira">
            {destinos
              .filter((d) => d.tipo === 'carteira_principal' || d.tipo === 'carteira_satelite')
              .map((d) => (
                <option key={d.bolso_id} value={`c${d.bolso_id}`}>
                  {d.nome}
                </option>
              ))}
          </optgroup>
        )}
      </select>
    )
  }

  function linhaAtivo(a: Alocacao) {
    const e = porAtivo[a.ativo_id]
    const fora = e.destino.startsWith('c')
    const novo = a.ativo_id < 0
    const comPeso = !soMover && !fora && e.destino !== ''
    const legenda = novo
      ? `novo · ${
          a.preco !== null
            ? a.moeda === 'USD'
              ? `${dolares(a.preco)} nos EUA`
              : `${reais(a.preco)} na B3`
            : a.moeda === 'USD'
              ? 'em dólar'
              : 'em reais'
        }`
      : a.quantidade === 0
        ? 'sem posição'
        : a.valor_brl === null
          ? 'sem preço'
          : reais(a.valor_brl)
    if (soMover) {
      return (
        <li key={a.ativo_id} className="linha-ativo-meta so-mover">
          <span className="nome">
            {a.ticker}
            <small>{legenda}</small>
          </span>
          {campoDestino(a, e)}
        </li>
      )
    }
    const naCarteira = comPeso ? ((pesoDoBloco(e.destino) ?? 0) / 100) * ((paraNumero(e.peso) ?? 0) / 100) : 0
    return (
      <li
        key={a.ativo_id}
        className={`linha-ativo-meta${arrasto?.id === a.ativo_id ? ' arrastando' : ''}`}
      >
        <button
          type="button"
          className="alca"
          aria-label={`Arrastar ${a.ticker} para outro bloco`}
          title="Arraste para outro bloco"
          onPointerDown={(ev) => {
            ev.preventDefault()
            ev.currentTarget.setPointerCapture(ev.pointerId)
            ponteiro.current = { y: ev.clientY, folha: ev.currentTarget.closest('.folha') }
            setArrasto({ id: a.ativo_id, ticker: a.ticker, x: ev.clientX, y: ev.clientY, alvo: null })
          }}
          onPointerMove={(ev) => {
            if (arrasto?.id !== a.ativo_id) return
            ponteiro.current.y = ev.clientY
            setArrasto({ ...arrasto, x: ev.clientX, y: ev.clientY, alvo: alvoEm(ev.clientX, ev.clientY) })
          }}
          onPointerUp={(ev) => {
            if (arrasto?.id !== a.ativo_id) return
            const alvo = alvoEm(ev.clientX, ev.clientY)
            if (alvo !== null && alvo !== e.destino) mudarAtivo(a.ativo_id, { destino: alvo })
            setArrasto(null)
          }}
          onPointerCancel={() => setArrasto(null)}
        >
          ⠿
        </button>
        <button
          type="button"
          className="nome"
          aria-expanded={aberto === a.ativo_id}
          title="Mudar de bloco ou de carteira"
          onClick={() => setAberto(aberto === a.ativo_id ? null : a.ativo_id)}
        >
          {a.ticker}
          <small>{legenda}</small>
        </button>
        {comPeso ? (
          <label className="peso-ativo">
            <input
              className="campo"
              inputMode="decimal"
              value={carregado || novo ? e.peso : ''}
              onChange={(ev) => mudarAtivo(a.ativo_id, { peso: ev.target.value })}
              aria-label={`Peso de ${a.ticker} no bloco (%)`}
            />
            %
          </label>
        ) : (
          <span />
        )}
        {naCarteira > 0 && (
          <small className="peso-efetivo">
            {pctCurto(naCarteira)} da carteira
            {carteira.peso_meta > 0 && ` · ${pctCurto(naCarteira * carteira.peso_meta)} do total`}
          </small>
        )}
        {(aberto === a.ativo_id || fora) && (
          <div className="destino-ativo">
            <span>{fora ? 'Vai para' : 'Mover para'}</span>
            {campoDestino(a, e)}
            {novo && (
              <button type="button" className="link perigo-link" onClick={() => tirarNovo(a.ativo_id)}>
                Tirar
              </button>
            )}
          </div>
        )}
      </li>
    )
  }

  /** Cabeçalho que ordena os ativos (vale para todos os blocos). */
  function cabecalhoAtivos() {
    const seta = (c: Ordem['campo']) => (ordem?.campo === c ? (ordem.desc ? ' ↓' : ' ↑') : '')
    return (
      <li className="cabecalho-ativos" aria-hidden={false}>
        <span />
        <button type="button" className="link" onClick={() => ordenar('ticker')}>
          Ativo{seta('ticker')}
        </button>
        <button type="button" className="link" onClick={() => ordenar('peso')}>
          % no bloco{seta('peso')}
        </button>
      </li>
    )
  }

  /** "+ ativo": ticker e moeda de um ativo que ainda não se tem, para pôr na meta. */
  function novoAtivo(bloco: string) {
    if (novoEm !== bloco) {
      return (
        <button
          type="button"
          className="link"
          onClick={() => {
            setNovoEm(bloco)
            setTickerNovo('')
            setEscolhido(null)
            setErroNovo(null)
          }}
        >
          + ativo
        </button>
      )
    }
    return (
      <div className="novo-ativo">
        <input
          className="campo"
          value={tickerNovo}
          placeholder={moedaNovo === 'BRL' ? 'Ticker ou nome (busca na B3)' : 'Ticker ou nome (busca nos EUA)'}
          autoFocus
          autoCapitalize="characters"
          autoComplete="off"
          onChange={(ev) => {
            setTickerNovo(ev.target.value)
            setEscolhido(null)
          }}
          onKeyDown={(ev) => {
            if (ev.key === 'Enter') adicionarAtivo(bloco)
            if (ev.key === 'Escape') setNovoEm(null)
          }}
          aria-label="Ticker do ativo novo"
        />
        <select
          value={moedaNovo}
          onChange={(ev) => {
            setMoedaNovo(ev.target.value as 'BRL' | 'USD')
            setEscolhido(null)
            setSugestoes([])
          }}
          aria-label="Moeda"
        >
          <option value="BRL">R$</option>
          <option value="USD">US$</option>
        </select>
        <button type="button" className="secundario" onClick={() => adicionarAtivo(bloco)}>
          Adicionar
        </button>
        <button type="button" className="link" onClick={() => setNovoEm(null)}>
          Cancelar
        </button>
        {sugestoesVisiveis.length > 0 && (
          <ul className="sugestoes-bolsa" aria-label={moedaNovo === 'BRL' ? 'Ativos da B3' : 'Ativos dos EUA'}>
            {sugestoesVisiveis.map((x) => (
              <li key={x.ticker}>
                <button
                  type="button"
                  onClick={() => {
                    setTickerNovo(x.ticker)
                    setEscolhido(x)
                    setSugestoes([])
                  }}
                >
                  <strong>{x.ticker}</strong>
                  {x.tipo && <small className="tipo">{x.tipo}</small>}
                  <span className="nome-bolsa">{x.nome}</span>
                  <span className="preco-bolsa">
                    {x.preco === null ? '' : moedaNovo === 'USD' ? dolares(x.preco) : reais(x.preco)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {escolhido && escolhido.ticker === tickerNovo.trim().toUpperCase() && (
          <p className="origem escolhido-bolsa">
            {escolhido.nome}
            {escolhido.preco !== null &&
              ` · ${moedaNovo === 'USD' ? `${dolares(escolhido.preco)} nos EUA` : `${reais(escolhido.preco)} na B3`} (vira a cotação de hoje)`}
          </p>
        )}
        {erroNovo && <p className="erro">{erroNovo}</p>}
      </div>
    )
  }

  return (
    <Folha titulo={soMover ? 'Não alocados' : `Metas: ${carteira.nome}`} onFechar={onFechar}>
      {onVoltar && (
        <button type="button" className="link voltar-folha" onClick={onVoltar}>
          ‹ Gerir carteiras
        </button>
      )}
      <p className="origem">
        {soMover
          ? 'Ativos de carteiras apagadas. Escolha para onde vai cada um; o histórico vai junto.'
          : 'Peso de cada bloco na carteira e de cada ativo dentro do bloco: os dois somam 100%. Para mudar um ativo de bloco, arraste pela alça ⠿ ou toque no nome (que também o manda para outra carteira). "+ ativo" põe na meta um ativo que você ainda não tem.'}
      </p>
      {!soMover &&
        editados.map((b) => (
          <div
            key={b.chave}
            data-bloco={b.chave}
            className={`cartao-cadastro bloco-meta${arrasto && arrasto.alvo === b.chave ? ' alvo-arrasto' : ''}`}
          >
            <div className="cabecalho-bloco">
              <input
                className="campo"
                value={b.nome}
                placeholder="Nome do bloco"
                autoFocus={focar === b.chave}
                onChange={(e) => mudarBloco(b.chave, { nome: e.target.value })}
                aria-label="Nome do bloco"
              />
              <label className="peso-carteira">
                <input
                  className="campo"
                  inputMode="decimal"
                  value={b.peso}
                  onChange={(e) => mudarBloco(b.chave, { peso: e.target.value })}
                  aria-label={`Peso de ${b.nome || 'bloco novo'} na carteira (%)`}
                />
                %
              </label>
              <button
                type="button"
                className="link tirar"
                aria-label={`Apagar o bloco ${b.nome}`}
                title="Apagar o bloco (os ativos ficam sem bloco)"
                onClick={() => {
                  setEditados((bs) => bs.filter((x) => x.chave !== b.chave))
                  setPorAtivo((p) =>
                    Object.fromEntries(
                      Object.entries(p).map(([id, e]) => [id, e.destino === b.chave ? { ...e, destino: '' } : e]),
                    ),
                  )
                }}
              >
                ×
              </button>
            </div>
            <ul className="ativos-bloco">
              {ativosEm(b.chave).length > 0 && cabecalhoAtivos()}
              {ativosEm(b.chave).map(linhaAtivo)}
              {ativosEm(b.chave).length === 0 && (
                <li className="origem">Nenhum ativo: arraste um para cá ou use "+ ativo".</li>
              )}
            </ul>
            {ativosEm(b.chave).length > 0 && (() => {
              const soma = somaAtivos(b.chave)
              const certo = Math.abs(soma - 100) <= 0.05
              const doTotal = ((pesoDoBloco(b.chave) ?? 0) / 100) * carteira.peso_meta
              return (
                <div className="pe-bloco">
                  <span className={soma > 0 && !certo ? 'negativo' : undefined}>
                    Ativos <strong>{soma.toLocaleString('pt-BR', { maximumFractionDigits: 2 })}%</strong>
                    {soma > 0 && !certo && ` · ${soma < 100 ? 'faltam' : 'sobram'} ${Math.abs(100 - soma).toLocaleString('pt-BR', { maximumFractionDigits: 2 })}%`}
                    {doTotal > 0 && <small> · bloco = {pctCurto(doTotal)} do total</small>}
                  </span>
                  <button type="button" className="link" onClick={() => dividirIgual(b.chave)}>
                    Dividir igual
                  </button>
                </div>
              )
            })()}
            {novoAtivo(b.chave)}
          </div>
        ))}
      {!soMover && (
        <button
          type="button"
          className="link adicionar-carteira"
          onClick={() => {
            const chave = `n${proxima}`
            setEditados((bs) => [...bs, { chave, id: null, nome: '', peso: '0' }])
            setProxima((n) => n + 1)
            setFocar(chave)
          }}
        >
          + novo bloco
        </button>
      )}
      {(ativosEm('').length > 0 || (arrasto && !soMover)) && (
        <div
          data-bloco=""
          className={`cartao-cadastro bloco-meta${arrasto && arrasto.alvo === '' ? ' alvo-arrasto' : ''}`}
        >
          <div className="cabecalho-bloco">
            <strong>{soMover ? 'Ficam aqui' : 'Sem bloco'}</strong>
          </div>
          <ul className="ativos-bloco">
            {ativosEm('').map(linhaAtivo)}
            {ativosEm('').length === 0 && <li className="origem">Solte aqui para tirar do bloco.</li>}
          </ul>
        </div>
      )}
      {saindo.length > 0 && (
        <div className="cartao-cadastro bloco-meta">
          <div className="cabecalho-bloco">
            <strong>Vão para outra carteira</strong>
          </div>
          <ul className="ativos-bloco">{saindo.map(linhaAtivo)}</ul>
        </div>
      )}
      {!soMover && (
        <p className="total-orc">
          Blocos <strong>{totalBlocos.toFixed(1).replace('.', ',')}%</strong>
        </p>
      )}
      {arrasto && (
        <div className="fantasma-arrasto" style={{ left: arrasto.x, top: arrasto.y }} aria-hidden="true">
          {arrasto.ticker}
        </div>
      )}
      {erro && <p className="erro">{erro}</p>}
      <button type="button" className="principal" onClick={salvar}>
        {soMover ? 'Mover' : 'Salvar metas'}
      </button>
    </Folha>
  )
}

/**
 * Ficha do ativo (ativo_detalhe): em que carteira e bloco está — e a troca, num passo
 * (alocar_ativo) —, a posição de hoje, os lançamentos (negociações e proventos, do
 * histórico do MyProfit e do app) e as cotações gravadas.
 */
type DetalheAtivo = {
  ativo: {
    id: number
    ticker: string
    nome: string | null
    grupo: string | null
    moeda: 'BRL' | 'USD'
    bolso_id: number
    bolso: string
    bolso_tipo: TipoCarteira
    bloco_id: number | null
    bloco: string | null
  }
  posicao: {
    quantidade: number
    custo_brl: number
    preco: number | null
    preco_em: string | null
    cambio: number | null
    valor_brl: number | null
  } | null
  totais: { comprado: number; vendido: number; proventos: number; proventos_12m: number; primeira_compra: string | null }
  lancamentos: { data: string; tipo: string; quantidade: number; valor_brl: number; origem: string }[]
  cotacoes: { data: string; preco: number; fonte: string }[]
}
type FiltroLanc = 'todos' | 'negociacoes' | 'proventos'

const dataCurta = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`
const dolares = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'USD' })
const ROTULO_LANC: Record<string, string> = {
  compra: 'Compra',
  venda: 'Venda',
  provento: 'Provento',
  posicao_inicial: 'Posição de partida',
  ajuste: 'Ajuste',
}

function FolhaAtivo({
  ativoId,
  carteiras,
  blocos,
  podeEditar,
  onFechar,
  onSalvo,
}: {
  ativoId: number
  carteiras: CarteiraReal[]
  blocos: Bloco[]
  podeEditar: boolean
  onFechar: () => void
  onSalvo: (mensagem: string) => void
}) {
  const [d, setD] = useState<DetalheAtivo | null>(null)
  const [erroCarga, setErroCarga] = useState(false)
  const [carteira, setCarteira] = useState('')
  const [bloco, setBloco] = useState('')
  const [filtro, setFiltro] = useState<FiltroLanc | null>(null)
  const [mostrar, setMostrar] = useState(20)
  const [todasCotacoes, setTodasCotacoes] = useState(false)
  const [erro, setErro] = useState<string | null>(null)
  const [salvando, setSalvando] = useState(false)

  useEffect(() => {
    let cancelado = false
    supabase.rpc('ativo_detalhe', { p_ativo_id: ativoId }).then(({ data, error }) => {
      if (cancelado) return
      if (error || !data) return setErroCarga(true)
      const x = data as DetalheAtivo
      setD(x)
      const movivel = x.ativo.bolso_tipo === 'carteira_principal' || x.ativo.bolso_tipo === 'carteira_satelite'
      setCarteira(movivel ? String(x.ativo.bolso_id) : '')
      setBloco(x.ativo.bloco_id === null ? '' : String(x.ativo.bloco_id))
    })
    return () => {
      cancelado = true
    }
  }, [ativoId])

  if (!d) {
    return (
      <Folha titulo="Ativo" onFechar={onFechar}>
        <p className="origem">{erroCarga ? 'Não foi possível abrir o ativo.' : 'Carregando…'}</p>
      </Folha>
    )
  }

  const { ativo, posicao, totais } = d
  const saldo = ativo.bolso_tipo === 'previdencia'
  const usd = ativo.moeda === 'USD'
  const precoTexto = (v: number) => (usd ? dolares(v) : reais(v))
  const mudouCarteira = carteira !== '' && Number(carteira) !== ativo.bolso_id
  const mudou = carteira !== '' && (mudouCarteira || bloco !== (ativo.bloco_id === null ? '' : String(ativo.bloco_id)))
  const blocosDaCarteira = blocos.filter((b) => String(b.bolso_id) === carteira).sort((a, b) => a.ordem - b.ordem)
  const nomeCarteira = (id: string) => carteiras.find((c) => String(c.bolso_id) === id)?.nome ?? ''

  const negociacoes = d.lancamentos.filter((l) => l.tipo !== 'provento')
  const proventos = d.lancamentos.filter((l) => l.tipo === 'provento')
  const filtroAtual: FiltroLanc = filtro ?? (negociacoes.length > 0 ? 'negociacoes' : 'todos')
  const lista = filtroAtual === 'negociacoes' ? negociacoes : filtroAtual === 'proventos' ? proventos : d.lancamentos
  const cotacoes = todasCotacoes ? d.cotacoes : d.cotacoes.slice(0, 8)

  const q = posicao?.quantidade ?? 0
  const custo = posicao?.custo_brl ?? 0
  const valor = posicao?.valor_brl ?? null
  const resultado = valor === null ? null : valor - custo

  async function salvar() {
    setErro(null)
    setSalvando(true)
    const { error } = await supabase.rpc('alocar_ativo', {
      p_ativo_id: ativo.id,
      p_bolso_id: Number(carteira),
      p_bloco_id: bloco === '' ? null : Number(bloco),
    })
    setSalvando(false)
    if (error) return setErro('Não foi possível salvar.')
    onSalvo(mudouCarteira ? `${ativo.ticker} foi para ${nomeCarteira(carteira)}.` : `Bloco de ${ativo.ticker} atualizado.`)
  }

  return (
    <Folha titulo={ativo.ticker} onFechar={onFechar}>
      {(ativo.nome || ativo.grupo || usd) && (
        <p className="origem">{[ativo.nome, ativo.grupo, usd ? 'em dólar' : null].filter(Boolean).join(' · ')}</p>
      )}

      <section className="cartao-cadastro ficha-carteira" aria-label="Carteira">
        {podeEditar && !saldo ? (
          <>
            <div className="linha-dupla">
              <label>
                Carteira
                <select
                  value={carteira}
                  onChange={(e) => {
                    setCarteira(e.target.value)
                    setBloco(
                      Number(e.target.value) === ativo.bolso_id && ativo.bloco_id !== null ? String(ativo.bloco_id) : '',
                    )
                  }}
                >
                  {carteira === '' && (
                    <option value="" disabled>
                      {ativo.bolso} (escolha uma)
                    </option>
                  )}
                  {carteiras.map((c) => (
                    <option key={c.bolso_id} value={c.bolso_id}>
                      {c.nome}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Bloco
                <select value={bloco} onChange={(e) => setBloco(e.target.value)} disabled={carteira === ''}>
                  {blocosDaCarteira.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.nome}
                    </option>
                  ))}
                  <option value="">Sem bloco</option>
                </select>
              </label>
            </div>
            {mudou && (
              <>
                <p className="origem">
                  {mudouCarteira
                    ? `O histórico de ${ativo.ticker} vai junto para ${nomeCarteira(carteira)}. `
                    : ''}
                  {bloco !== '' ? 'O peso dele no bloco começa em zero: ajuste em "Editar metas".' : ''}
                </p>
                {erro && <p className="erro">{erro}</p>}
                <button type="button" className="principal" onClick={salvar} disabled={salvando}>
                  {mudouCarteira ? `Mover para ${nomeCarteira(carteira)}` : 'Salvar bloco'}
                </button>
              </>
            )}
          </>
        ) : (
          <p className="ficha-onde">
            <span>Carteira</span> <strong>{ativo.bolso}</strong>
            {ativo.bloco && (
              <>
                {' '}
                · <span>Bloco</span> <strong>{ativo.bloco}</strong>
              </>
            )}
          </p>
        )}
      </section>

      <h3 className="titulo-ficha">Posição</h3>
      <dl className="ficha-numeros">
        {!saldo && (
          <>
            <div>
              <dt>Quantidade</dt>
              <dd>{num(q, 6)}</dd>
            </div>
            <div>
              <dt>Preço médio</dt>
              <dd>{q > 0 ? reais(custo / q) : '–'}</dd>
            </div>
            <div>
              <dt>Preço{posicao?.preco_em ? ` em ${dataCurta(posicao.preco_em)}` : ''}</dt>
              <dd>
                {posicao?.preco == null ? 'sem preço' : precoTexto(posicao.preco)}
                {usd && posicao?.cambio ? <small>dólar a {num(posicao.cambio)}</small> : null}
              </dd>
            </div>
          </>
        )}
        <div>
          <dt>{saldo ? 'Aportado' : 'Custo'}</dt>
          <dd>{reais(custo)}</dd>
        </div>
        <div>
          <dt>{saldo ? 'Saldo' : 'Valor hoje'}</dt>
          <dd>{valor === null ? '–' : reais(valor)}</dd>
        </div>
        <div>
          <dt>Resultado</dt>
          <dd className={resultado !== null && resultado < 0 ? 'negativo' : undefined}>
            {resultado === null ? '–' : reais(resultado)}
            {resultado !== null && custo > 0 && <small>{pct(resultado / custo)} sobre o custo</small>}
          </dd>
        </div>
        {!saldo && (
          <>
            <div>
              <dt>Proventos recebidos</dt>
              <dd>{reais(totais.proventos)}</dd>
            </div>
            <div>
              <dt>Proventos em 12 meses</dt>
              <dd>
                {reais(totais.proventos_12m)}
                {valor !== null && valor > 0 && totais.proventos_12m > 0 && (
                  <small>{pct(totais.proventos_12m / valor)} do valor de hoje</small>
                )}
              </dd>
            </div>
          </>
        )}
      </dl>
      {totais.primeira_compra && (
        <p className="origem">
          Desde {dataCurta(totais.primeira_compra)}
          {totais.comprado > 0 ? ` · comprado ${reais(totais.comprado)}` : ''}
          {totais.vendido > 0 ? ` · vendido ${reais(totais.vendido)}` : ''}. Valores em reais.
        </p>
      )}

      <h3 className="titulo-ficha">Lançamentos</h3>
      {d.lancamentos.length === 0 ? (
        <p className="origem">Nenhum lançamento.</p>
      ) : (
        <>
          <div className="segmentos pequenos" role="tablist" aria-label="Lançamentos">
            {(
              [
                ['todos', 'Todos', d.lancamentos.length],
                ['negociacoes', 'Negociações', negociacoes.length],
                ['proventos', 'Proventos', proventos.length],
              ] as const
            ).map(([k, rotulo, n]) => (
              <button
                key={k}
                type="button"
                role="tab"
                aria-selected={filtroAtual === k}
                className={filtroAtual === k ? 'ativo' : undefined}
                onClick={() => {
                  setFiltro(k)
                  setMostrar(20)
                }}
              >
                {rotulo} <small>{n}</small>
              </button>
            ))}
          </div>
          <ul className="lancamentos-ativo">
            {lista.slice(0, mostrar).map((l, i) => (
              <li key={`${l.data}-${l.tipo}-${i}`}>
                <span className="data">{dataCurta(l.data)}</span>
                <span className="o-que">
                  {ROTULO_LANC[l.tipo] ?? l.tipo}
                  {!saldo && l.tipo !== 'provento' && l.quantidade !== 0 && (
                    <small>
                      {num(l.quantidade, 6)}
                      {l.valor_brl > 0 && l.tipo !== 'ajuste' ? ` × ${reais(l.valor_brl / Math.abs(l.quantidade))}` : ''}
                    </small>
                  )}
                </span>
                <span className="valor">{l.tipo === 'ajuste' ? '' : reais(l.valor_brl)}</span>
              </li>
            ))}
          </ul>
          {lista.length > mostrar && (
            <button type="button" className="link" onClick={() => setMostrar((m) => m + 50)}>
              Mostrar mais ({lista.length - mostrar})
            </button>
          )}
        </>
      )}

      <h3 className="titulo-ficha">Cotações</h3>
      {d.cotacoes.length === 0 ? (
        <p className="origem">Nenhuma cotação gravada ainda.</p>
      ) : (
        <>
          <ul className="lancamentos-ativo">
            {cotacoes.map((c, i) => {
              const anterior = d.cotacoes[i + 1]
              return (
                <li key={c.data}>
                  <span className="data">{dataCurta(c.data)}</span>
                  <span className="o-que">
                    {anterior ? (
                      <small>{pct(c.preco / anterior.preco - 1)} desde a anterior</small>
                    ) : (
                      <small>{c.fonte === 'manual' ? 'digitada' : c.fonte === 'myprofit' ? 'MyProfit' : c.fonte}</small>
                    )}
                  </span>
                  <span className="valor">{precoTexto(c.preco)}</span>
                </li>
              )
            })}
          </ul>
          {d.cotacoes.length === 1 && (
            <p className="origem">As próximas entram a cada "Atualizar preços".</p>
          )}
          {!todasCotacoes && d.cotacoes.length > 8 && (
            <button type="button" className="link" onClick={() => setTodasCotacoes(true)}>
              Ver todas ({d.cotacoes.length})
            </button>
          )}
        </>
      )}
    </Folha>
  )
}

function alternar(conjunto: Set<string>, chave: string) {
  const n = new Set(conjunto)
  if (n.has(chave)) n.delete(chave)
  else n.add(chave)
  return n
}

/**
 * Ativos agrupados por bloco, com o peso real e a meta de cada bloco. Com metas, na
 * ordem dos blocos; sem metas, do maior para o menor. "Sem bloco" por último.
 */
function agruparBlocos(alocacao: Alocacao[]): GrupoMeta[] {
  const grupos: (GrupoMeta & { ordem: number })[] = []
  for (const a of alocacao) {
    const chave = a.bloco_id === null ? 'sem-bloco' : `b${a.bloco_id}`
    let g = grupos.find((x) => x.chave === chave)
    if (!g) {
      g = { chave, nome: a.bloco ?? 'Sem bloco', real: 0, meta: 0, valor: 0, itens: [], ordem: a.bloco_ordem ?? Infinity }
      grupos.push(g)
    }
    g.real += a.peso_real ?? 0
    g.meta += a.peso_meta
    g.valor += a.valor_brl ?? 0
    g.itens.push({ chave: `a${a.ativo_id}`, nome: a.ticker, real: a.peso_real ?? 0, meta: a.peso_meta, valor: a.valor_brl })
  }
  for (const g of grupos) g.itens.sort((x, y) => (y.valor ?? 0) - (x.valor ?? 0))
  const comMeta = grupos.some((g) => g.meta > 0)
  return grupos.sort(
    (x, y) =>
      Number(x.chave === 'sem-bloco') - Number(y.chave === 'sem-bloco') ||
      (comMeta ? x.ordem - y.ordem : y.valor - x.valor),
  )
}

/**
 * Cartão de meta × real: uma linha por grupo (bloco ou carteira) que abre nos itens
 * (ativos ou blocos), e um botão para abrir ou fechar todos. Sem metas definidas,
 * mostra só o peso real.
 */
function MetaReal({
  titulo,
  total,
  blocos,
  classe,
  rodape,
  vazio,
  rotuloItens = 'ativos',
  onEditarMetas,
  rotuloEditar = 'Editar metas',
  onAbrirItem,
}: {
  titulo: string
  total: number
  blocos: GrupoMeta[]
  classe?: string
  rodape?: ReactNode
  vazio?: string
  rotuloItens?: string
  onEditarMetas?: () => void
  rotuloEditar?: string
  /** Toque num item (ativo) abre a ficha dele. */
  onAbrirItem?: (chave: string) => void
}) {
  const [abertos, setAbertos] = useState<Set<string>>(() => new Set())
  const comMeta = blocos.some((b) => b.meta > 0)
  const todosAbertos = blocos.length > 0 && blocos.every((b) => abertos.has(b.chave))

  return (
    <Cartao titulo={titulo} extra={reaisInteiros(total)} classe={classe}>
      {vazio ? (
        <p className="origem">{vazio}</p>
      ) : (
        <>
          <div className="legenda-meta">
            <span className="chave-real" aria-hidden="true" /> real
            {comMeta && (
              <>
                <span className="chave-meta" aria-hidden="true" /> meta
              </>
            )}
            <button
              type="button"
              className="link abrir-todos"
              aria-pressed={todosAbertos}
              onClick={() => setAbertos(todosAbertos ? new Set() : new Set(blocos.map((b) => b.chave)))}
            >
              {todosAbertos ? 'Fechar todos' : `Abrir todos os ${rotuloItens}`}
            </button>
          </div>
          {!comMeta && <p className="origem">Sem metas ainda: defina em "{rotuloEditar}".</p>}
          <ul className="lista-meta">
            {blocos.map((b) => {
              const aberto = abertos.has(b.chave)
              const itensComMeta = b.meta > 0 && b.itens.some((i) => i.meta > 0)
              return (
                <li key={b.chave}>
                  <button
                    type="button"
                    className="linha-meta bloco"
                    aria-expanded={aberto}
                    onClick={() => setAbertos((x) => alternar(x, b.chave))}
                  >
                    <span className="nome">
                      <span className="seta" aria-hidden="true">
                        {aberto ? '▾' : '▸'}
                      </span>
                      {b.nome}
                      {!comMeta && <small>{b.itens.length}</small>}
                    </span>
                    <BarraMeta real={b.real} meta={comMeta ? b.meta : 0} />
                    <span className="pcts">
                      <strong>{pct(b.real)}</strong> {comMeta && <small>meta {pct(b.meta)}</small>}
                    </span>
                    {comMeta ? <Diferenca d={b.real - b.meta} /> : <span className="dif na-meta" />}
                    <span className="valor">{reaisInteiros(b.valor)}</span>
                  </button>
                  {aberto && (
                    <ul className="ativos-meta">
                      {b.itens.map((a) => {
                        const conteudo = (
                          <>
                            <span className="nome">{a.nome}</span>
                            <BarraMeta real={a.real} meta={itensComMeta ? a.meta : 0} />
                            <span className="pcts">
                              <strong>{pct(a.real)}</strong> {itensComMeta && <small>meta {pct(a.meta)}</small>}
                            </span>
                            {itensComMeta ? <Diferenca d={a.real - a.meta} /> : <span className="dif na-meta" />}
                            <span className="valor">{a.valor === null ? 'sem preço' : reaisInteiros(a.valor)}</span>
                          </>
                        )
                        return onAbrirItem ? (
                          <li key={a.chave}>
                            <button
                              type="button"
                              className="linha-meta abre-ficha"
                              title={`Abrir ${a.nome}`}
                              onClick={() => onAbrirItem(a.chave)}
                            >
                              {conteudo}
                            </button>
                          </li>
                        ) : (
                          <li key={a.chave} className="linha-meta">
                            {conteudo}
                          </li>
                        )
                      })}
                    </ul>
                  )}
                </li>
              )
            })}
          </ul>
        </>
      )}
      <div className="pe-meta">
        {rodape}
        {onEditarMetas && (
          <button type="button" className="link editar-metas" onClick={onEditarMetas}>
            {rotuloEditar}
          </button>
        )}
      </div>
    </Cartao>
  )
}

/**
 * Barra de meta × real: o preenchimento é o real, o traço é a meta. Escala fixa de 0
 * a 100% da carteira (marcas leves em 25, 50 e 75%), igual em todos os cartões.
 */
function BarraMeta({ real, meta }: { real: number; meta: number }) {
  const largura = (v: number) => `${Math.min(Math.max(v, 0), 1) * 100}%`
  return (
    <span className="barra-meta" aria-hidden="true">
      <span className={meta > 0 && real > meta + 0.01 ? 'real acima' : 'real'} style={{ width: largura(real) }} />
      {meta > 0 && <span className="meta" style={{ left: largura(meta) }} />}
    </span>
  )
}

/** Distância até a meta em pontos percentuais; abaixo de 1 p.p. conta como na meta. */
function Diferenca({ d }: { d: number }) {
  const pp = d * 100
  if (Math.abs(pp) < 1) return <span className="dif na-meta">na meta</span>
  return (
    <span className={pp > 0 ? 'dif acima' : 'dif abaixo'}>
      {pp > 0 ? '+' : '−'}
      {Math.abs(pp).toFixed(1).replace('.', ',')} p.p.
    </span>
  )
}
