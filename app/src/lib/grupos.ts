// Cor de conteúdo de cada grupo do orçamento (docs/07-identidade-visual.md):
// aparece em ponto, barra e gráfico, nunca em botão nem em texto.
const CORES: [RegExp, string][] = [
  [/^ganhos/i, 'var(--grupo-ganhos)'],
  [/^poupan/i, 'var(--grupo-poupanca)'],
  [/^metas/i, 'var(--grupo-metas)'],
  [/^custo de vida/i, 'var(--grupo-custo)'],
  [/^fora do custo/i, 'var(--grupo-fora)'],
]

/** A cor do grupo pelo nome; grupos sem cor própria (Descontos) ficam sem. */
export function corDoGrupo(nome: string | null | undefined): string | undefined {
  if (!nome) return undefined
  return CORES.find(([re]) => re.test(nome.trim()))?.[1]
}
