// O banco devolve no máximo 1.000 linhas por consulta e corta o resto sem avisar
// (max_rows do Supabase). Quem soma ou lista vários meses precisa buscar em páginas.
const PAGINA = 1000

type Pagina = { data: unknown[] | null; count: number | null; error: unknown }

/**
 * Todas as linhas de uma consulta. `pagina(de, ate)` monta a consulta com
 * `count: 'exact'`, uma ordem sem empates (termine pelo id) e `.range(de, ate)`.
 */
export async function buscarTudo<T>(
  pagina: (de: number, ate: number) => PromiseLike<Pagina>,
): Promise<{ data: T[] | null; error: unknown }> {
  const primeira = await pagina(0, PAGINA - 1)
  if (primeira.error || !primeira.data) return { data: null, error: primeira.error ?? true }
  const restantes = []
  for (let de = PAGINA; de < (primeira.count ?? 0); de += PAGINA) restantes.push(pagina(de, de + PAGINA - 1))
  const demais = await Promise.all(restantes)
  const falha = demais.find((p) => p.error || !p.data)
  if (falha) return { data: null, error: falha.error ?? true }
  return { data: [primeira, ...demais].flatMap((p) => p.data as T[]), error: null }
}
