import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import { paraNumero, reais } from '../lib/formato'

/**
 * Aportes e resgates (o "Guardar"): o histórico de um bolso, na reserva e em cada
 * projeto, e a linha que abre a edição ali mesmo (valor, data, sentido, apagar). A
 * mesma linha aparece em Lançamentos, na lista "Guardado e resgatado no mês".
 */

export type Movimento = {
  id: number
  data: string
  valor: number
  tipo: string
  bolso: string | null
  descricao: string | null
  conta_no_saldo?: boolean
}

const ROTULO: Record<string, string> = { aporte: 'Aporte', resgate: 'Resgate' }

/** '2026-11-23' -> '23/11/26' */
const dataCurta = (d: string) => {
  const [a, m, dia] = d.split('-')
  return `${dia}/${m}/${a.slice(2)}`
}

const QUANTOS = 6 // o resto fica atrás do "Ver todos"

export function HistoricoBolso({
  bolsoId,
  podeEditar,
  versao = 0,
  onMudou,
}: {
  bolsoId: number
  podeEditar: boolean
  versao?: number // muda quando algo foi gravado fora daqui (aplicar, resgatar)
  onMudou: (aviso: string) => void
}) {
  const [resultado, setResultado] = useState<{ chave: string; lista: Movimento[] | null } | null>(null)
  const [recarga, setRecarga] = useState(0)
  const [todos, setTodos] = useState(false)
  const chave = `${bolsoId}|${versao}|${recarga}`

  useEffect(() => {
    let cancelado = false
    supabase
      .from('v_movimento_bolso')
      .select('id,data,valor,tipo,bolso,descricao,conta_no_saldo')
      .eq('bolso_id', bolsoId)
      .order('data', { ascending: false })
      .order('id', { ascending: false })
      .then(({ data, error }) => {
        if (!cancelado) setResultado({ chave, lista: error ? null : (data as Movimento[]) })
      })
    return () => {
      cancelado = true
    }
  }, [bolsoId, chave])

  const lista = resultado?.lista ?? null
  if (!resultado) return <p className="vazio">Carregando…</p>
  if (lista === null) return <p className="erro">Não foi possível carregar o histórico.</p>
  if (lista.length === 0) return <p className="vazio">Nenhum aporte ou resgate registrado.</p>

  const visiveis = todos ? lista : lista.slice(0, QUANTOS)
  const algumAntes = lista.some((m) => m.conta_no_saldo === false)

  return (
    <div className="historico-bolso">
      <ul>
        {visiveis.map((m) => (
          <LinhaMovimento
            key={m.id}
            mov={m}
            podeEditar={podeEditar}
            onMudou={(aviso) => {
              setRecarga((r) => r + 1)
              onMudou(aviso)
            }}
          />
        ))}
      </ul>
      {lista.length > QUANTOS && (
        <button type="button" className="discreto" onClick={() => setTodos((t) => !t)}>
          {todos ? 'Ver só os últimos' : `Ver todos (${lista.length})`}
        </button>
      )}
      {algumAntes && (
        <p className="origem">
          "Antes do saldo de partida": já estava dentro do saldo informado ao definir ou corrigir o saldo, por isso não
          muda o saldo estimado. Apagar um desses não muda o saldo; para corrigir o saldo, use "Corrigir o saldo com o
          valor do banco".
        </p>
      )}
    </div>
  )
}

/**
 * Uma linha de aporte ou resgate. Com `diaDoMes` (Lançamentos), mostra o bolso e o dia;
 * sem ele (histórico de um bolso), o tipo e a data.
 */
export function LinhaMovimento({
  mov,
  podeEditar,
  diaDoMes,
  onMudou,
}: {
  mov: Movimento
  podeEditar: boolean
  diaDoMes?: string
  onMudou: (aviso: string) => void
}) {
  const [aberto, setAberto] = useState(false)
  const rotulo = ROTULO[mov.tipo] ?? mov.tipo
  const antes = mov.conta_no_saldo === false

  return (
    <li className={aberto ? 'movimento aberto' : 'movimento'}>
      <button
        type="button"
        className="linha"
        disabled={!podeEditar}
        aria-expanded={aberto}
        onClick={() => setAberto((a) => !a)}
      >
        <span className="texto">
          <span className="nome">
            {diaDoMes ? (mov.bolso ?? mov.descricao ?? 'Sem destino') : rotulo}
            {antes && <small className="parcela">antes do saldo de partida</small>}
          </span>
          <span className="detalhe">
            {diaDoMes ? `${rotulo} · ${diaDoMes}` : dataCurta(mov.data)}
            {mov.descricao && (diaDoMes ? mov.bolso : true) ? ` · ${mov.descricao}` : ''}
          </span>
        </span>
        <span className="valor">
          {mov.tipo === 'resgate' ? '−' : ''}
          {reais(mov.valor)}
        </span>
      </button>
      {aberto && (
        <EditorMovimento
          mov={mov}
          onFechar={() => setAberto(false)}
          onMudou={(aviso) => {
            setAberto(false)
            onMudou(aviso)
          }}
        />
      )}
    </li>
  )
}

function EditorMovimento({
  mov,
  onFechar,
  onMudou,
}: {
  mov: Movimento
  onFechar: () => void
  onMudou: (aviso: string) => void
}) {
  const [tipo, setTipo] = useState(mov.tipo === 'resgate' ? 'resgate' : 'aporte')
  const [valor, setValor] = useState(mov.valor.toFixed(2).replace('.', ','))
  const [data, setData] = useState(mov.data)
  const [confirmando, setConfirmando] = useState(false)
  const [erro, setErro] = useState<string | null>(null)
  const [salvando, setSalvando] = useState(false)

  async function salvar() {
    const v = paraNumero(valor)
    if (v === null || v <= 0) return setErro('Valor inválido.')
    if (!data) return setErro('Informe a data.')
    setErro(null)
    setSalvando(true)
    const { error } = await supabase.rpc('editar_transferencia', { p_id: mov.id, p_valor: v, p_data: data, p_tipo: tipo })
    setSalvando(false)
    if (error) setErro('Não foi possível salvar. Nada foi alterado.')
    else onMudou(tipo === 'resgate' ? 'Resgate corrigido.' : 'Aporte corrigido.')
  }

  async function apagar() {
    setSalvando(true)
    const { error } = await supabase.from('transferencia').delete().eq('id', mov.id)
    setSalvando(false)
    if (error) setErro('Não foi possível apagar.')
    else onMudou(mov.tipo === 'resgate' ? 'Resgate apagado.' : 'Aporte apagado.')
  }

  return (
    <div className="editor-movimento">
      <div className="segmentos pequenos" role="tablist" aria-label="Sentido">
        {(['aporte', 'resgate'] as const).map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={tipo === t}
            className={tipo === t ? 'ativo' : undefined}
            onClick={() => setTipo(t)}
          >
            {ROTULO[t]}
          </button>
        ))}
      </div>
      <div className="linha-dupla">
        <label>
          Valor (R$)
          <input className="campo" inputMode="decimal" value={valor} onChange={(e) => setValor(e.target.value)} />
        </label>
        <label>
          Data
          <input className="campo" type="date" value={data} onChange={(e) => setData(e.target.value)} />
        </label>
      </div>
      {erro && <p className="erro">{erro}</p>}
      {confirmando ? (
        <div className="confirmar-apagar">
          <p>
            Apagar este {mov.tipo === 'resgate' ? 'resgate' : 'aporte'} de {reais(mov.valor)} não pode ser desfeito.
          </p>
          <div className="botoes-movimento">
            <button type="button" className="perigo" disabled={salvando} onClick={apagar}>
              Apagar
            </button>
            <button type="button" className="discreto" onClick={() => setConfirmando(false)}>
              Não
            </button>
          </div>
        </div>
      ) : (
        <div className="botoes-movimento">
          <button type="button" className="principal" disabled={salvando} onClick={salvar}>
            {salvando ? 'Salvando…' : 'Salvar'}
          </button>
          <button type="button" className="discreto" onClick={onFechar}>
            Cancelar
          </button>
          <button type="button" className="link perigo-link" onClick={() => setConfirmando(true)}>
            Apagar…
          </button>
        </div>
      )}
    </div>
  )
}
