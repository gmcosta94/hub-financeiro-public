import { useEffect, useMemo, useRef, useState } from 'react'
import { competenciaAtual, mesCurto, nomeDoMes, somarMeses } from '../lib/formato'

/**
 * Mês da tela de Lançamentos, no topo: as setas andam de um em um, e o nome abre a
 * lista para marcar vários meses, um ano inteiro ou todos. Os anos vêm dos meses que
 * têm registro (v_mes_lancamento), do mais recente para o mais antigo.
 */

/** Competências marcadas ('AAAA-MM-01'); null = todos os meses. */
export type Meses = Set<string> | null

/** Linha da view v_mes_lancamento. */
export type MesComLancamento = { competencia: string; lancamentos: number; transferencias: number }

function rotuloDosMeses(meses: Meses): string {
  if (meses === null) return 'Todos os meses'
  const lista = [...meses].sort()
  if (lista.length === 0) return 'Nenhum mês'
  if (lista.length === 1) return nomeDoMes(lista[0])
  if (lista.length === 2) return `${mesCurto(lista[0])} e ${mesCurto(lista[1])}`
  const seguidos = lista.every((m, i) => i === 0 || somarMeses(lista[i - 1], 1) === m)
  return seguidos ? `${mesCurto(lista[0])} a ${mesCurto(lista[lista.length - 1])}` : `${lista.length} meses`
}

export function FiltroMeses({
  meses,
  disponiveis,
  onMudar,
}: {
  meses: Meses
  disponiveis: MesComLancamento[]
  onMudar: (meses: Meses) => void
}) {
  const [aberto, setAberto] = useState(false)
  const caixa = useRef<HTMLElement>(null)

  // Fecha ao clicar fora ou com Esc.
  useEffect(() => {
    if (!aberto) return
    const fora = (e: MouseEvent) => {
      if (caixa.current && !caixa.current.contains(e.target as Node)) setAberto(false)
    }
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setAberto(false)
    }
    document.addEventListener('mousedown', fora)
    document.addEventListener('keydown', esc)
    return () => {
      document.removeEventListener('mousedown', fora)
      document.removeEventListener('keydown', esc)
    }
  }, [aberto])

  const porMes = useMemo(() => new Map(disponiveis.map((m) => [m.competencia, m])), [disponiveis])
  const anos = [
    ...new Set([...porMes.keys(), ...(meses ?? []), competenciaAtual()].map((c) => c.slice(0, 4))),
  ].sort((a, b) => b.localeCompare(a))

  const marcado = (c: string) => (meses === null ? porMes.has(c) : meses.has(c))
  function alternar(lista: string[], marcar: boolean) {
    const n = new Set(meses ?? porMes.keys())
    for (const c of lista) {
      if (marcar) n.add(c)
      else n.delete(c)
    }
    onMudar(n)
  }

  const unico = meses?.size === 1 ? [...meses][0] : null

  return (
    <header className="mes mes-filtro" ref={caixa}>
      <button aria-label="Mês anterior" disabled={!unico} onClick={() => unico && onMudar(new Set([somarMeses(unico, -1)]))}>
        ‹
      </button>
      <h1>
        <button
          type="button"
          className="mes-titulo"
          aria-haspopup="true"
          aria-expanded={aberto}
          onClick={() => setAberto((a) => !a)}
        >
          {rotuloDosMeses(meses)}
        </button>
      </h1>
      <button aria-label="Mês seguinte" disabled={!unico} onClick={() => unico && onMudar(new Set([somarMeses(unico, 1)]))}>
        ›
      </button>

      {aberto && (
        <div className="filtro-lista" role="group" aria-label="Meses">
          <div className="filtro-topo">
            <label className="todos-os-meses">
              <input
                type="checkbox"
                checked={meses === null}
                onChange={(e) => onMudar(e.target.checked ? null : new Set())}
              />
              Todos os meses
            </label>
            <button type="button" className="link" onClick={() => onMudar(new Set([competenciaAtual()]))}>
              Só o mês atual
            </button>
          </div>
          {anos.map((ano) => {
            const doAno = Array.from({ length: 12 }, (_, i) => `${ano}-${String(i + 1).padStart(2, '0')}-01`)
            const comRegistro = doAno.filter((c) => porMes.has(c))
            const todos = comRegistro.length > 0 && comRegistro.every(marcado)
            const algum = doAno.some(marcado)
            return (
              <div key={ano} className="filtro-grupo">
                <label className="filtro-opcao grupo">
                  <input
                    type="checkbox"
                    checked={todos}
                    disabled={comRegistro.length === 0}
                    ref={(el) => {
                      if (el) el.indeterminate = algum && !todos
                    }}
                    onChange={(e) => (e.target.checked ? alternar(comRegistro, true) : alternar(doAno, false))}
                  />
                  {ano}
                </label>
                <div className="grade-meses">
                  {doAno.map((c) => {
                    const m = porMes.get(c)
                    return (
                      <button
                        key={c}
                        type="button"
                        className={m ? 'mes-opcao' : 'mes-opcao vazia'}
                        aria-pressed={marcado(c)}
                        aria-label={`${nomeDoMes(c)}, ${m?.lancamentos ?? 0} lançamentos`}
                        onClick={() => alternar([c], !marcado(c))}
                      >
                        {mesCurto(c).slice(0, 3)}
                        <small>{m?.lancamentos ?? 0}</small>
                      </button>
                    )
                  })}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </header>
  )
}
