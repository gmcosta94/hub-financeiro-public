import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import { competenciaAtual, mesCurto, nomeDoDia, reais } from '../lib/formato'
import { corDoGrupo } from '../lib/grupos'
import { Info } from '../lib/graficos'

// Uma célula do relatório: uma linha (categoria, bolso, bloco ou total) num mês, ou no
// total do ano (competencia nula). Regras e somas vêm prontas de resultados_ano(); o
// que está por trás de cada número, de resultados_detalhe() (clicar no valor).
type Celula = {
  competencia: string | null
  tipo: 'linha' | 'bloco' | 'total'
  chave: string
  bloco: string | null
  posicao: number
  nome: string
  ordem: number
  sentido: number // 1: mais é melhor; -1: menos é melhor; 0: sem juízo
  orcado: number | null // nulo quando filtrado por meio de pagamento
  realizado: number | null
  anterior: number | null
  ganhos: number | null
}

type Linha = {
  chave: string
  tipo: Celula['tipo']
  bloco: string | null
  posicao: number
  nome: string
  sentido: number
  porMes: Map<string, Celula>
  total: Celula | null
}

type Modo = 'orcado' | 'horizontal' | 'vertical'

type Nivel = 'grupos' | 'categorias' | 'itens'

const NIVEIS: { id: Nivel; nome: string; explica: string }[] = [
  { id: 'grupos', nome: 'Grupos', explica: 'Só Ganhos, Poupança e Investimentos, Metas, Custo de Vida, Fora do Custo de Vida e os totais' },
  { id: 'categorias', nome: 'Categorias', explica: 'Os grupos abertos nas categorias' },
  { id: 'itens', nome: 'Itens', explica: 'As categorias abertas nos itens' },
]

/** Itens de uma linha (categoria): nome e valor por mês. */
type Itens = Map<string, Map<string, Map<string, number>>>

const MODOS: { id: Modo; nome: string; explica: string }[] = [
  {
    id: 'orcado',
    nome: 'vs orçado',
    explica: 'Variação do realizado sobre o orçado. Verde quando entrou ou foi guardado mais, ou gasto menos, do que o orçado.',
  },
  {
    id: 'horizontal',
    nome: 'vs mês anterior',
    explica:
      'Análise horizontal: variação sobre o mês anterior (no total, sobre os mesmos meses do ano anterior). Verde quando entrou ou foi guardado mais, ou gasto menos.',
  },
  {
    id: 'vertical',
    nome: '% dos ganhos',
    explica: 'Análise vertical: quanto cada linha representa dos ganhos do período. Sem cor: é composição, não é bom nem ruim.',
  },
]

const MESES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez']
const inteiro = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 0 })
const valor = (v: number) => (Math.round(v) < 0 ? `−${inteiro.format(-v)}` : inteiro.format(v))

/** Texto e cor do percentual ao lado do realizado, conforme a comparação escolhida. */
function comparar(c: Celula | undefined | null, modo: Modo): { texto: string; classe: string } | null {
  if (!c || c.realizado === null) return null
  if (modo === 'vertical') {
    if (!c.ganhos) return { texto: '–', classe: 'neutro' }
    const p = (c.realizado / c.ganhos) * 100
    return { texto: `${p.toLocaleString('pt-BR', { maximumFractionDigits: Math.abs(p) < 10 ? 1 : 0 })}%`, classe: 'neutro' }
  }
  const base = modo === 'orcado' ? c.orcado : c.anterior
  if (base === null) return { texto: '–', classe: 'neutro' }
  if (base === 0) return { texto: c.realizado === 0 ? '0%' : '–', classe: 'neutro' }
  const v = (c.realizado - base) / Math.abs(base)
  const r = Math.round(v * 100)
  const texto = Math.abs(r) > 999 ? (r > 0 ? '>+999%' : '<−999%') : r === 0 ? '0%' : `${r > 0 ? '+' : '−'}${Math.abs(r)}%`
  const classe = r === 0 || c.sentido === 0 ? 'neutro' : v * c.sentido > 0 ? 'bom' : 'ruim'
  return { texto, classe }
}

/** Dica ao passar o mouse: os três números de referência da célula. */
function dica(c: Celula | undefined | null, rotulo: string): string | undefined {
  if (!c || c.realizado === null) return undefined
  const partes = [`${rotulo}: ${reais(c.realizado)}`]
  if (c.orcado !== null) partes.push(`orçado ${reais(c.orcado)}`)
  if (c.anterior !== null) partes.push(`${c.competencia ? 'mês anterior' : 'ano anterior'} ${reais(c.anterior)}`)
  return partes.join(' · ')
}

export function Resultados() {
  const [ano, setAno] = useState(() => new Date().getFullYear())
  const [anos, setAnos] = useState<number[]>(() => [new Date().getFullYear()])
  const [modoEscolhido, setModo] = useState<Modo>('orcado')
  // Meio de pagamento (conta ou cartão): o demonstrativo só com o que passou por ele.
  const [conta, setConta] = useState<number | null>(null)
  const [contas, setContas] = useState<{ id: number; nome: string; ativa: boolean }[]>([])
  // Filtrado não há orçado: "vs orçado" vira "vs mês anterior".
  const modo: Modo = conta !== null && modoEscolhido === 'orcado' ? 'horizontal' : modoEscolhido
  const [mesAtual] = useState(competenciaAtual)
  const [recolhidos, setRecolhidos] = useState<Set<string>>(() => new Set())
  const [dados, setDados] = useState<{
    ano: number
    conta: number | null
    celulas: Celula[]
    itens: Itens
    erro: string | null
  } | null>(null)
  // Categorias abertas nos itens.
  const [abertas, setAbertas] = useState<Set<string>>(() => new Set())
  // Célula aberta no detalhe: a linha e o mês (nulo = total do ano).
  const [detalhe, setDetalhe] = useState<{ chave: string; nome: string; mes: string | null; item?: string } | null>(null)

  useEffect(() => {
    let cancelado = false
    supabase
      .from('conta')
      .select('id,nome,ativa')
      .order('id')
      .then(({ data }) => {
        if (!cancelado) setContas((data ?? []) as { id: number; nome: string; ativa: boolean }[])
      })
    return () => {
      cancelado = true
    }
  }, [])
  const tabela = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let cancelado = false
    // Do primeiro ano com lançamento até o último (parcelas e contas já lançadas no
    // futuro), ou o ano atual.
    const ponta = (asc: boolean) =>
      supabase.from('lancamento').select('competencia').order('competencia', { ascending: asc }).limit(1)
    Promise.all([ponta(true), ponta(false)]).then(([a, b]) => {
      const ano = (r: typeof a) => Number(((r.data ?? [])[0] as { competencia?: string } | undefined)?.competencia?.slice(0, 4))
      const atual = new Date().getFullYear()
      const primeiro = Math.min(ano(a) || atual, atual)
      const ultimo = Math.max(ano(b) || atual, atual)
      if (!cancelado) setAnos(Array.from({ length: ultimo - primeiro + 1 }, (_, i) => primeiro + i))
    })
    return () => {
      cancelado = true
    }
  }, [])

  useEffect(() => {
    let cancelado = false
    const args = conta === null ? { p_ano: ano } : { p_ano: ano, p_conta_id: conta }
    Promise.all([supabase.rpc('resultados_ano', args), supabase.rpc('resultados_itens', args)]).then(([{ data, error }, it]) => {
      if (cancelado) return
      const itens: Itens = new Map()
      for (const x of (it.data ?? []) as { competencia: string; chave: string; item: string; valor: number }[]) {
        let porItem = itens.get(x.chave)
        if (!porItem) itens.set(x.chave, (porItem = new Map()))
        let porMes = porItem.get(x.item)
        if (!porMes) porItem.set(x.item, (porMes = new Map()))
        porMes.set(x.competencia, Number(x.valor))
      }
      setDados({
        ano,
        conta,
        itens,
        celulas: ((data ?? []) as Celula[]).map((c) => ({
          ...c,
          orcado: c.orcado === null ? null : Number(c.orcado),
          realizado: c.realizado === null ? null : Number(c.realizado),
          anterior: c.anterior === null ? null : Number(c.anterior),
          ganhos: c.ganhos === null ? null : Number(c.ganhos),
        })),
        erro: error || it.error ? 'Não foi possível carregar os resultados.' : null,
      })
    })
    return () => {
      cancelado = true
    }
  }, [ano, conta])

  // Meses com realizado (os que entram no relatório) e as linhas na ordem da planilha.
  const { meses, linhas } = useMemo(() => {
    const celulas = dados?.celulas ?? []
    const meses = [...new Set(celulas.filter((c) => c.competencia && c.realizado !== null).map((c) => c.competencia as string))].sort()
    const porChave = new Map<string, Linha>()
    for (const c of celulas) {
      let l = porChave.get(c.chave)
      if (!l) {
        l = { chave: c.chave, tipo: c.tipo, bloco: c.bloco, posicao: c.posicao, nome: c.nome, sentido: c.sentido, porMes: new Map(), total: null }
        porChave.set(c.chave, l)
      }
      if (c.competencia) l.porMes.set(c.competencia, c)
      else l.total = c
    }
    const todas = [...porChave.values()]
    const ordem = new Map(celulas.map((c) => [c.chave, c.ordem]))
    todas.sort((a, b) => a.posicao - b.posicao || (ordem.get(a.chave) ?? 0) - (ordem.get(b.chave) ?? 0) || a.nome.localeCompare(b.nome))
    // Linha sem nada no ano some; bloco de uma linha só mostra o próprio bloco.
    const vazia = (l: Linha) => meses.every((m) => !l.porMes.get(m)?.realizado && !l.porMes.get(m)?.orcado)
    const linhasDoBloco = (b: string | null) => todas.filter((l) => l.tipo === 'linha' && l.bloco === b && !vazia(l))
    // Filtrado por meio de pagamento, some também o bloco ou total sem nada no ano
    // (Ganhos num cartão, por exemplo).
    const filtrado = dados?.conta !== null && dados?.conta !== undefined
    const zerada = (l: Linha) => meses.every((m) => !l.porMes.get(m)?.realizado)
    const linhas = todas.filter(
      (l) => (l.tipo !== 'linha' || (!vazia(l) && linhasDoBloco(l.bloco).length > 1)) && !(filtrado && l.tipo !== 'linha' && zerada(l)),
    )
    return { meses, linhas }
  }, [dados])

  // No celular a tabela não cabe: abre rolada até os meses mais recentes e o total.
  const anoCarregado = dados?.ano
  useEffect(() => {
    const t = tabela.current
    if (t) t.scrollLeft = t.scrollWidth
  }, [anoCarregado, meses.length])

  const blocosComLinhas = new Set(linhas.filter((l) => l.tipo === 'linha').map((l) => l.bloco))
  const nomeConta = contas.find((c) => c.id === conta)?.nome
  const explicacao = MODOS.find((m) => m.id === modo)?.explica
  const atualizado = dados?.ano === ano && dados?.conta === conta
  // Meses depois do atual mostram só o que já está lançado; o total do ano soma até o
  // mês atual (num ano que ainda não começou, soma o previsto), como resultados_ano.
  const futuros = meses.filter((m) => m > mesAtual)
  const mesesDoTotal = futuros.length === meses.length ? meses : meses.filter((m) => m <= mesAtual)
  const comItens = linhas.filter((l) => l.tipo === 'linha' && dados?.itens.has(l.chave)).map((l) => l.chave)
  // "Ver por": só os grupos (Ganhos, Poupança, Custo de Vida...), as categorias ou os
  // itens. As setas de cada linha continuam valendo; misturado, nenhum fica marcado.
  const gruposRecolhiveis = [...blocosComLinhas].filter((b): b is string => b !== null)
  const nivel: Nivel | null =
    gruposRecolhiveis.length > 0 && gruposRecolhiveis.every((b) => recolhidos.has(b))
      ? 'grupos'
      : recolhidos.size === 0 && abertas.size === 0
        ? 'categorias'
        : recolhidos.size === 0 && comItens.length > 0 && comItens.every((c) => abertas.has(c))
          ? 'itens'
          : null

  function verPor(n: Nivel) {
    setRecolhidos(n === 'grupos' ? new Set(gruposRecolhiveis) : new Set())
    setAbertas(n === 'itens' ? new Set(comItens) : new Set())
  }

  function abrirItens(chave: string) {
    setAbertas((a) => {
      const n = new Set(a)
      if (n.has(chave)) n.delete(chave)
      else n.add(chave)
      return n
    })
  }

  /** Itens de uma linha, do maior para o menor no total. */
  function itensDe(chave: string) {
    const porItem = dados?.itens.get(chave)
    if (!porItem) return []
    return [...porItem]
      .map(([nome, porMes]) => ({ nome, porMes, total: mesesDoTotal.reduce((t, m) => t + (porMes.get(m) ?? 0), 0) }))
      .filter((x) => meses.some((m) => porMes(x, m)))
      .sort((a, b) => Math.abs(b.total) - Math.abs(a.total) || a.nome.localeCompare(b.nome))
  }

  function alternar(bloco: string) {
    setRecolhidos((r) => {
      const n = new Set(r)
      if (n.has(bloco)) n.delete(bloco)
      else n.add(bloco)
      return n
    })
  }

  return (
    <main className="resultados">
      <div className="controles-resultados">
        <select
          className="campo filtro-conta"
          aria-label="Meio de pagamento"
          value={conta ?? ''}
          onChange={(e) => setConta(e.target.value ? Number(e.target.value) : null)}
        >
          <option value="">Todos os meios de pagamento</option>
          {contas.map((c) => (
            <option key={c.id} value={c.id}>
              {c.nome}
              {c.ativa ? '' : ' (inativa)'}
            </option>
          ))}
        </select>
        <div className="segmentos comparacao" role="tablist" aria-label="Percentual ao lado do realizado">
          {MODOS.map((m) => (
            <button
              key={m.id}
              type="button"
              role="tab"
              aria-selected={m.id === modo}
              className={m.id === modo ? 'ativo' : undefined}
              disabled={m.id === 'orcado' && conta !== null}
              title={m.id === 'orcado' && conta !== null ? 'O orçamento não é por meio de pagamento' : undefined}
              onClick={() => setModo(m.id)}
            >
              {m.nome}
            </button>
          ))}
        </div>
        <Info rotulo="Como ler a comparação">{explicacao}</Info>
        <div className="ver-por">
          <span id="rotulo-ver-por">Ver por</span>
          <div className="segmentos pequenos" role="group" aria-labelledby="rotulo-ver-por">
            {NIVEIS.map((n) => (
              <button
                key={n.id}
                type="button"
                aria-pressed={nivel === n.id}
                className={nivel === n.id ? 'ativo' : undefined}
                title={n.explica}
                onClick={() => verPor(n.id)}
              >
                {n.nome}
              </button>
            ))}
          </div>
        </div>
      </div>
      {(conta !== null || futuros.length > 0) && (
        <p className="origem">
          {conta !== null &&
            `Só o que passou por ${nomeConta ?? 'este meio de pagamento'}: lançamentos e aportes ou resgates dele, sem orçado. `}
          {futuros.length > 0 &&
            (futuros.length === meses.length
              ? 'Ano ainda não começou: os meses mostram só o que já está lançado neles (parcelas, contas já registradas).'
              : 'Meses marcados “previsto” mostram só o que já está lançado neles (parcelas, contas já registradas) e não entram no total.')}
        </p>
      )}

      {dados?.erro && <p className="erro">{dados.erro}</p>}
      {!dados && <p className="vazio">Carregando…</p>}
      {dados && !dados.erro && meses.length === 0 && <p className="vazio">Nenhum lançamento em {ano}.</p>}

      {meses.length > 0 && (
        <div ref={tabela} className={atualizado ? 'tabela-resultados' : 'tabela-resultados recarregando'}>
          <table>
            <thead>
              <tr>
                <th scope="col" className="nome">
                  <label className="escolher-ano">
                    R$ ·
                    <select aria-label="Ano" value={ano} onChange={(e) => setAno(Number(e.target.value))}>
                      {anos.map((a) => (
                        <option key={a} value={a}>
                          {a}
                        </option>
                      ))}
                    </select>
                  </label>
                </th>
                {meses.map((m) => (
                  <th key={m} scope="col">
                    {MESES[Number(m.slice(5, 7)) - 1]}
                    {m === mesAtual && (
                      <small className="parcial" title="Mês em andamento">
                        parcial
                      </small>
                    )}
                    {m > mesAtual && (
                      <small className="parcial" title="Só o que já está lançado (parcelas, contas já registradas)">
                        previsto
                      </small>
                    )}
                  </th>
                ))}
                <th scope="col" className="col-total">
                  Total
                </th>
              </tr>
            </thead>
            <tbody>
              {linhas.map((l) => {
                if (l.tipo === 'linha' && l.bloco && recolhidos.has(l.bloco)) return null
                const recolhivel = l.tipo === 'bloco' && blocosComLinhas.has(l.bloco)
                const aberto = !(l.bloco && recolhidos.has(l.bloco))
                const temItens = l.tipo === 'linha' && dados?.itens.has(l.chave)
                const itensAbertos = temItens && abertas.has(l.chave)
                return (
                  <Fragment key={l.chave}>
                  <tr className={`tipo-${l.tipo} linha-${l.chave}`}>
                    <th scope="row" className="nome">
                      {temItens ? (
                        <button
                          type="button"
                          className="abre-itens"
                          aria-expanded={itensAbertos}
                          aria-label={`${itensAbertos ? 'Fechar' : 'Abrir'} os itens de ${l.nome}`}
                          onClick={() => abrirItens(l.chave)}
                        >
                          <span className="seta" aria-hidden="true">
                            {itensAbertos ? '▾' : '▸'}
                          </span>
                          {l.nome}
                        </button>
                      ) : recolhivel ? (
                        <button type="button" aria-expanded={aberto} onClick={() => alternar(l.bloco as string)}>
                          <span className="seta" aria-hidden="true">
                            {aberto ? '▾' : '▸'}
                          </span>
                          <PontoGrupo nome={l.tipo === 'bloco' ? l.nome : null} />
                          {l.nome}
                        </button>
                      ) : (
                        <>
                          <PontoGrupo nome={l.tipo === 'bloco' ? l.nome : null} />
                          {l.nome}
                        </>
                      )}
                    </th>
                    {meses.map((m) => (
                      <CelulaValor
                        key={m}
                        c={l.porMes.get(m)}
                        modo={modo}
                        rotulo={`${l.nome}, ${MESES[Number(m.slice(5, 7)) - 1]}`}
                        onAbrir={temDetalhe(l) ? () => setDetalhe({ chave: l.chave, nome: l.nome, mes: m }) : undefined}
                      />
                    ))}
                    <CelulaValor
                      c={l.total}
                      modo={modo}
                      rotulo={`${l.nome}, total`}
                      total
                      onAbrir={temDetalhe(l) ? () => setDetalhe({ chave: l.chave, nome: l.nome, mes: null }) : undefined}
                    />
                  </tr>
                  {itensAbertos &&
                    itensDe(l.chave).map((x) => (
                      <tr key={`${l.chave}|${x.nome}`} className="tipo-item">
                        <th scope="row" className="nome">
                          {x.nome}
                        </th>
                        {meses.map((m) => (
                          <td key={m}>
                            {porMes(x, m) ? (
                              <button
                                type="button"
                                className="valor abrir-detalhe"
                                aria-label={`Ver os lançamentos de ${x.nome}, ${mesCurto(m)}`}
                                onClick={() => setDetalhe({ chave: l.chave, nome: `${l.nome}: ${x.nome}`, mes: m, item: x.nome })}
                              >
                                {valor(x.porMes.get(m) as number)}
                              </button>
                            ) : (
                              <span className="valor vazio-celula">–</span>
                            )}
                            <small aria-hidden="true" />
                          </td>
                        ))}
                        <td className="col-total">
                          {Math.round(x.total * 100) !== 0 ? (
                            <button
                              type="button"
                              className="valor abrir-detalhe"
                              aria-label={`Ver os lançamentos de ${x.nome}, total`}
                              onClick={() => setDetalhe({ chave: l.chave, nome: `${l.nome}: ${x.nome}`, mes: null, item: x.nome })}
                            >
                              {valor(x.total)}
                            </button>
                          ) : (
                            <span className="valor">–</span>
                          )}
                          <small aria-hidden="true" />
                        </td>
                      </tr>
                    ))}
                  </Fragment>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      {detalhe && dados && meses.length > 0 && (
        <DetalheCelula
          chave={detalhe.chave}
          nome={detalhe.nome}
          mes={detalhe.mes}
          item={detalhe.item}
          inicio={meses[0]}
          fim={meses[meses.length - 1]}
          conta={dados.conta}
          nomeConta={contas.find((c) => c.id === dados.conta)?.nome ?? null}
          onFechar={() => setDetalhe(null)}
        />
      )}
    </main>
  )
}

function PontoGrupo({ nome }: { nome: string | null }) {
  const cor = corDoGrupo(nome)
  return cor ? <span className="ponto-grupo" style={{ background: cor }} aria-hidden="true" /> : null
}

const porMes = (x: { porMes: Map<string, number> }, m: string) => Math.round((x.porMes.get(m) ?? 0) * 100) !== 0

/** Linhas cujo número se abre nos registros: categorias, bolsos, blocos e os resgates da reserva. */
const temDetalhe = (l: Linha) => l.tipo !== 'total' || l.chave === 'resgates_reserva'

function CelulaValor({
  c,
  modo,
  rotulo,
  total,
  onAbrir,
}: {
  c: Celula | undefined | null
  modo: Modo
  rotulo: string
  total?: boolean
  onAbrir?: () => void
}) {
  const comp = comparar(c, modo)
  return (
    <td className={total ? 'col-total' : undefined} title={dica(c, rotulo)}>
      {c && c.realizado !== null ? (
        <>
          {onAbrir && Math.round(c.realizado * 100) !== 0 ? (
            <button type="button" className="valor abrir-detalhe" aria-label={`Ver os lançamentos de ${rotulo}`} onClick={onAbrir}>
              {valor(c.realizado)}
            </button>
          ) : (
            <span className="valor">{valor(c.realizado)}</span>
          )}
          {comp && <small className={comp.classe}>{comp.texto}</small>}
        </>
      ) : (
        <span className="valor vazio-celula">–</span>
      )}
    </td>
  )
}

type Registro = {
  origem: 'lancamento' | 'transferencia'
  id: number
  competencia: string
  data: string
  descricao: string | null
  detalhe: string | null
  conta: string | null
  valor: number
}

/**
 * O que está por trás de um número de Resultados: os lançamentos (e aportes ou
 * resgates) da linha no mês, ou no ano. Do mês, leva à aba Lançamentos já filtrada.
 */
function DetalheCelula({
  chave,
  nome,
  mes,
  item,
  inicio,
  fim,
  conta,
  nomeConta,
  onFechar,
}: {
  chave: string
  nome: string
  mes: string | null
  item?: string
  inicio: string
  fim: string
  conta: number | null
  nomeConta: string | null
  onFechar: () => void
}) {
  const [registros, setRegistros] = useState<Registro[] | null>(null)
  const [erro, setErro] = useState(false)

  useEffect(() => {
    let cancelado = false
    const filtro = {
      p_chave: chave,
      p_inicio: mes ?? inicio,
      p_fim: mes ?? fim,
      ...(conta === null ? {} : { p_conta_id: conta }),
    }
    // Linha de item: só os lançamentos daquele item (resultados_detalhe_item).
    const consulta =
      item === undefined
        ? supabase.rpc('resultados_detalhe', filtro)
        : supabase.rpc('resultados_detalhe_item', { ...filtro, p_item: item })
    consulta
      .then(({ data, error }) => {
        if (cancelado) return
        if (error) setErro(true)
        else setRegistros(((data ?? []) as Registro[]).map((r) => ({ ...r, valor: Number(r.valor) })))
      })
    return () => {
      cancelado = true
    }
  }, [chave, mes, item, inicio, fim, conta])

  useEffect(() => {
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onFechar()
    }
    document.addEventListener('keydown', esc)
    return () => document.removeEventListener('keydown', esc)
  }, [onFechar])

  const soma = (registros ?? []).reduce((t, r) => t + r.valor, 0)
  const periodo = mes ? mesCurto(mes) : inicio === fim ? mesCurto(inicio) : `${mesCurto(inicio)} a ${mesCurto(fim)}`

  // Lançamentos do mês com o mesmo filtro: meio de pagamento e as categorias dos
  // registros; aportes e resgates ficam na lista do fim do mês, e a tela rola até lá.
  function abrirLancamentos() {
    if (!mes || !registros) return
    const p = new URLSearchParams({ mes })
    if (nomeConta) p.set('conta', nomeConta)
    for (const c of new Set(registros.filter((r) => r.origem === 'lancamento').map((r) => r.detalhe ?? ''))) p.append('categoria', c)
    if (registros.some((r) => r.origem === 'transferencia')) p.set('guardado', '1')
    window.location.hash = `#/lancamentos?${p.toString()}`
  }

  return (
    <div className="folha-fundo" role="dialog" aria-modal="true" aria-label={`${nome}, ${periodo}`} onClick={onFechar}>
      <div className="folha detalhe-resultado" onClick={(e) => e.stopPropagation()}>
        <header>
          <h2>
            {nome}
            <small>
              {periodo}
              {nomeConta ? ` · ${nomeConta}` : ''}
            </small>
          </h2>
          <button type="button" className="fechar" aria-label="Fechar" onClick={onFechar}>
            ×
          </button>
        </header>
        {erro && <p className="erro">Não foi possível carregar os lançamentos.</p>}
        {!erro && registros === null && <p className="vazio">Carregando…</p>}
        {registros && registros.length === 0 && <p className="vazio">Nada registrado.</p>}
        {registros && registros.length > 0 && (
          <>
            <p className="soma-detalhe">
              {registros.length} {registros.length === 1 ? 'registro' : 'registros'} · <strong>{reais(soma)}</strong>
            </p>
            <ul className="lista-detalhe">
              {registros.map((r) => (
                <li key={`${r.origem}${r.id}`}>
                  <span className="texto">
                    <span className="nome">{r.descricao ?? 'Sem descrição'}</span>
                    <span className="detalhe">
                      {[mes ? nomeDoDia(r.data) : `${nomeDoDia(r.data)} (${mesCurto(r.competencia)})`, r.detalhe, r.conta]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </span>
                  <span className={r.valor < 0 ? 'valor estorno' : 'valor'}>{reais(r.valor)}</span>
                </li>
              ))}
            </ul>
          </>
        )}
        {mes && registros && registros.length > 0 && (
          <button type="button" className="secundario" onClick={abrirLancamentos}>
            Ver em Lançamentos
          </button>
        )}
      </div>
    </div>
  )
}
