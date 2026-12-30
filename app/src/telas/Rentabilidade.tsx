import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import { compacto, mesCurto, paraNumero, reaisInteiros } from '../lib/formato'
import { Cartao, Linhas } from '../lib/graficos'
import type { BolsoInvest, DadosRentabilidade, Objetivo } from '../lib/investimentos'

/**
 * Aposentadoria (objetivo: alvo, quanto já tem, aporte mensal pela premissa e pela
 * rentabilidade realizada) e a rentabilidade de cada bolso desde o primeiro aporte
 * (taxa interna de retorno, nominal e real). Conta no banco: objetivo_situacao,
 * rentabilidade_investimentos. Os dados vêm de useRentabilidade (lib/investimentos).
 */

const pct = (v: number | null | undefined) => (v === null || v === undefined ? '–' : `${(v * 100).toFixed(1).replace('.', ',')}%`)

/** Cartão de cada objetivo (hoje, a aposentadoria), ao lado da reserva de emergência. */
export function Aposentadoria({
  dados,
  podeEditar,
  onSalvo,
}: {
  dados: DadosRentabilidade
  podeEditar: boolean
  onSalvo: () => void
}) {
  const [editando, setEditando] = useState<Objetivo | null>(null)
  return (
    <>
      {dados.objetivos.map((o) => (
        <Cartao key={o.objetivo_id} titulo={o.nome} extra={`${pct(o.progresso)} do alvo`} classe="cartao-objetivo">
          <button type="button" className="objetivo-corpo" disabled={!podeEditar} onClick={() => setEditando(o)}>
            <span className="objetivo-topo">
              <strong>{reaisInteiros(o.valor_atual)}</strong>
              <small>
                de {reaisInteiros(o.alvo)} até {mesCurto(o.data_alvo)}
              </small>
            </span>
            <span className="barra" aria-hidden="true">
              <span style={{ width: `${Math.min(o.progresso * 100, 100)}%` }} />
            </span>
            <span className="numeros-projeto">
              <span>
                <small>Renda alvo</small>
                {reaisInteiros(o.renda_mensal_alvo)}/mês
              </span>
              <span>
                <small>Retirada</small>
                {pct(o.taxa_retirada_anual)} a.a.
              </span>
              <span>
                <small>Faltam</small>
                {Math.floor(o.meses / 12)} anos
              </span>
            </span>
            <span className="aportes-objetivo">
              <span>
                <small>Aporte pela premissa ({pct(o.taxa_real_anual)} real a.a.)</small>
                <span>
                  <strong>{reaisInteiros(o.aporte_premissa)}</strong>/mês
                </span>
              </span>
              {o.aporte_realizada !== null && (
                <span>
                  <small>Pelo realizado ({pct(o.taxa_real_realizada)} real a.a.)</small>
                  <span>
                    <strong>{reaisInteiros(o.aporte_realizada)}</strong>/mês
                  </span>
                </span>
              )}
            </span>
            <small className="sub">Em reais de hoje · conta {o.bolsos}</small>
          </button>
        </Cartao>
      ))}
      {editando && (
        <EditorObjetivo
          objetivo={editando}
          bolsos={dados.bolsos}
          onFechar={() => setEditando(null)}
          onSalvo={() => {
            setEditando(null)
            onSalvo()
          }}
        />
      )}
    </>
  )
}

type PontoProjecao = { competencia: string; com_aporte: number; sem_aporte: number; alvo: number; atinge_em: string | null }

/** Quanto falta entre duas competências, em anos e meses ("2 anos e 3 meses"). */
function distancia(de: string, ate: string) {
  const [a1, m1] = de.split('-').map(Number)
  const [a2, m2] = ate.split('-').map(Number)
  const total = Math.abs((a2 - a1) * 12 + (m2 - m1))
  const anos = Math.floor(total / 12)
  const meses = total % 12
  const partes = [anos ? `${anos} ${anos === 1 ? 'ano' : 'anos'}` : '', meses ? `${meses} ${meses === 1 ? 'mês' : 'meses'}` : '']
  return partes.filter(Boolean).join(' e ')
}

/**
 * Projeção do objetivo até a data alvo (projecao_objetivo): o patrimônio dos bolsos
 * com o aporte do campo e sem novos aportes, contra a linha do alvo. O campo começa
 * no aporte necessário pela premissa; mudando o aporte ou a taxa, a frase diz quando
 * o alvo chega.
 */
export function ProjecaoObjetivo({ objetivo: o }: { objetivo: Objetivo }) {
  const [aporteTexto, setAporteTexto] = useState(() => String(Math.ceil(o.aporte_premissa)))
  const [taxa, setTaxa] = useState<'premissa' | 'realizada'>('premissa')
  const [pontos, setPontos] = useState<PontoProjecao[] | null>(null)
  const aporte = Math.max(paraNumero(aporteTexto) ?? 0, 0)
  const pelaRealizada = taxa === 'realizada' && o.taxa_real_realizada !== null
  const taxaReal = pelaRealizada ? o.taxa_real_realizada! : o.taxa_real_anual
  // O aporte que chega ao alvo na data, pela taxa escolhida.
  const necessario = Math.ceil(pelaRealizada ? (o.aporte_realizada ?? o.aporte_premissa) : o.aporte_premissa)

  useEffect(() => {
    let ativo = true
    const espera = setTimeout(async () => {
      const { data } = await supabase.rpc('projecao_objetivo', {
        p_objetivo_id: o.objetivo_id,
        p_aporte: aporte,
        p_taxa_real: taxaReal,
      })
      if (ativo) setPontos((data ?? []) as PontoProjecao[])
    }, 250)
    return () => {
      ativo = false
      clearTimeout(espera)
    }
    // valor_atual, alvo e data_alvo mudam quando o objetivo é editado: refaz a conta.
  }, [o.objetivo_id, o.valor_atual, o.alvo, o.data_alvo, aporte, taxaReal])

  const ultimo = pontos?.[pontos.length - 1]
  const fim = o.data_alvo.slice(0, 7) + '-01'
  let frase = ''
  if (ultimo) {
    const atinge = ultimo.atinge_em
    const comQuanto = `Com ${reaisInteiros(aporte)} por mês a ${pct(taxaReal)} real ao ano`
    if (atinge === null) frase = `${comQuanto}, o alvo não chega em 100 anos.`
    else if (atinge === fim) frase = `${comQuanto}, chega ao alvo em ${mesCurto(fim)}, a data planejada.`
    else if (atinge < fim) frase = `${comQuanto}, chega ao alvo em ${mesCurto(atinge)}, ${distancia(atinge, fim)} antes de ${mesCurto(fim)}.`
    else
      frase = `${comQuanto}, chega a ${reaisInteiros(ultimo.com_aporte)} em ${mesCurto(fim)} (${pct(ultimo.com_aporte / ultimo.alvo)} do alvo). O alvo viria em ${mesCurto(atinge)}, ${distancia(fim, atinge)} depois.`
  }

  return (
    <Cartao
      titulo={`${o.nome}: projeção`}
      extra="em reais de hoje"
      classe="painel-largo projecao-objetivo"
      info={`O que ${o.bolsos ?? 'os bolsos do objetivo'} valeriam em cada ano até ${mesCurto(o.data_alvo)}, rendendo a taxa real escolhida, com o aporte do campo (no início de cada mês) e sem novos aportes. O campo começa no aporte necessário pela premissa; "Usar o necessário" põe o que chega ao alvo na data pela taxa escolhida. A linha tracejada é o alvo: renda alvo × 12 ÷ taxa de retirada.`}
    >
      <div className="projecao-controles">
        <label>
          Aporte por mês (R$)
          <input inputMode="decimal" value={aporteTexto} onChange={(e) => setAporteTexto(e.target.value)} />
        </label>
        {o.taxa_real_realizada !== null && (
          <div className="segmentos" role="tablist" aria-label="Taxa real da projeção">
            <button
              type="button"
              role="tab"
              aria-selected={taxa === 'premissa'}
              className={taxa === 'premissa' ? 'ativo' : undefined}
              onClick={() => setTaxa('premissa')}
            >
              Premissa · {pct(o.taxa_real_anual)}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={taxa === 'realizada'}
              className={taxa === 'realizada' ? 'ativo' : undefined}
              onClick={() => setTaxa('realizada')}
            >
              Realizada · {pct(o.taxa_real_realizada)}
            </button>
          </div>
        )}
        {necessario !== Math.round(aporte) && (
          <button type="button" className="link" onClick={() => setAporteTexto(String(necessario))}>
            Usar o necessário ({reaisInteiros(necessario)})
          </button>
        )}
      </div>
      {pontos === null ? (
        <p className="vazio">Calculando…</p>
      ) : pontos.length === 0 ? (
        <p className="vazio">Sem dados para projetar.</p>
      ) : (
        <>
          <p className="frase-projecao">{frase}</p>
          <Linhas
            rotulos={pontos.map((p, i) => (i === 0 ? 'hoje' : p.competencia.slice(0, 4)))}
            titulos={pontos.map((p, i) => (i === 0 ? `hoje (${mesCurto(p.competencia)})` : mesCurto(p.competencia)))}
            series={[
              { nome: `Com ${reaisInteiros(aporte)}/mês`, valores: pontos.map((p) => p.com_aporte), serie: 1 },
              { nome: 'Sem novos aportes', valores: pontos.map((p) => p.sem_aporte), serie: 2 },
            ]}
            formato={reaisInteiros}
            formatoEixo={compacto}
            referencia={{ valor: pontos[0].alvo, nome: `Alvo ${compacto(pontos[0].alvo)}` }}
          />
        </>
      )}
    </Cartao>
  )
}

/** Rentabilidade desde o início, por carteira e no total, em tabela. */
export function TabelaRentabilidade({ dados }: { dados: DadosRentabilidade }) {
  return (
    <Cartao
      titulo="Rentabilidade desde o início"
      extra="ao ano"
      classe="painel-largo"
      info="Taxa interna de retorno: cada compra conta como dinheiro posto, cada venda e provento como dinheiro tirado, e o valor de hoje fecha a conta. Real = descontado o IPCA. Histórico do MyProfit até a posição de partida."
    >
      <div className="tabela-rolavel">
        <table className="tabela-simples">
          <thead>
            <tr>
              <th scope="col">Carteira</th>
              <th scope="col">Desde</th>
              <th scope="col">Nominal</th>
              <th scope="col">Real</th>
              <th scope="col">Ganho</th>
              <th scope="col">Proventos</th>
            </tr>
          </thead>
          <tbody>
            {dados.linhas.map(({ nome, bolso, r }) => (
              <tr key={nome} className={bolso ? undefined : 'total'}>
                <th scope="row">{nome}</th>
                <td>{r?.inicio ? mesCurto(r.inicio) : '–'}</td>
                <td>{pct(r?.taxa_nominal)}</td>
                <td className={r?.taxa_real !== null && r?.taxa_real !== undefined ? (r.taxa_real >= 0 ? 'bom' : 'ruim') : undefined}>
                  {pct(r?.taxa_real)}
                </td>
                <td>{r?.ganho !== null && r?.ganho !== undefined ? reaisInteiros(r.ganho) : '–'}</td>
                <td>{r?.proventos ? reaisInteiros(r.proventos) : '–'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Cartao>
  )
}

function EditorObjetivo({
  objetivo,
  bolsos,
  onFechar,
  onSalvo,
}: {
  objetivo: Objetivo
  bolsos: BolsoInvest[]
  onFechar: () => void
  onSalvo: () => void
}) {
  const fmt = (v: number) => String(Math.round(v * 1000) / 10).replace('.', ',')
  const [renda, setRenda] = useState(objetivo.renda_mensal_alvo.toFixed(2).replace('.', ','))
  const [retirada, setRetirada] = useState(fmt(objetivo.taxa_retirada_anual))
  const [real, setReal] = useState(fmt(objetivo.taxa_real_anual))
  const [data, setData] = useState(objetivo.data_alvo.slice(0, 7))
  const [escolhidos, setEscolhidos] = useState<number[]>(
    bolsos.filter((b) => (objetivo.bolsos ?? '').split(', ').includes(b.nome)).map((b) => b.id),
  )
  const [erro, setErro] = useState<string | null>(null)

  async function salvar() {
    setErro(null)
    const r = paraNumero(renda)
    const ret = paraNumero(retirada)
    const tr = paraNumero(real)
    if (r === null || r <= 0 || ret === null || ret <= 0 || tr === null || !data) return setErro('Preencha todos os campos.')
    if (escolhidos.length === 0) return setErro('Escolha ao menos um bolso.')
    const { error } = await supabase
      .from('objetivo')
      .update({
        renda_mensal_alvo: r,
        taxa_retirada_anual: ret / 100,
        taxa_real_anual: tr / 100,
        data_alvo: `${data}-01`,
      })
      .eq('id', objetivo.objetivo_id)
    if (error) return setErro('Não foi possível salvar.')
    const { error: e2 } = await supabase.rpc('definir_bolsos_objetivo', {
      p_objetivo_id: objetivo.objetivo_id,
      p_bolsos: escolhidos,
    })
    if (e2) return setErro('Não foi possível salvar os bolsos.')
    onSalvo()
  }

  return (
    <div className="folha-fundo" role="dialog" aria-modal="true" aria-label={`Editar ${objetivo.nome}`}>
      <div className="folha">
        <header>
          <h2>{objetivo.nome}</h2>
          <button type="button" className="fechar" aria-label="Fechar" onClick={onFechar}>
            ×
          </button>
        </header>
        <p className="origem">Tudo em reais de hoje. O alvo é a renda mensal × 12 ÷ a taxa de retirada.</p>
        <div className="linha-dupla">
          <label>
            Renda mensal alvo (R$)
            <input inputMode="decimal" value={renda} onChange={(e) => setRenda(e.target.value)} />
          </label>
          <label>
            Retirada (% ao ano)
            <input inputMode="decimal" value={retirada} onChange={(e) => setRetirada(e.target.value)} />
          </label>
        </div>
        <div className="linha-dupla">
          <label>
            Rentabilidade real (% a.a.)
            <input inputMode="decimal" value={real} onChange={(e) => setReal(e.target.value)} />
          </label>
          <label>
            Data alvo
            <input type="month" value={data} onChange={(e) => setData(e.target.value)} />
          </label>
        </div>
        <p className="rotulo">Bolsos que contam</p>
        {bolsos.map((b) => (
          <label key={b.id} className="marcar">
            <input
              type="checkbox"
              checked={escolhidos.includes(b.id)}
              onChange={(e) =>
                setEscolhidos((l) => (e.target.checked ? [...l, b.id] : l.filter((x) => x !== b.id)))
              }
            />
            {b.nome}
          </label>
        ))}
        {erro && <p className="erro">{erro}</p>}
        <button type="button" className="principal" onClick={salvar}>
          Salvar
        </button>
      </div>
    </div>
  )
}
