import { supabase } from './supabase'

/**
 * Ativos da B3 pela lista pública da brapi (sem chave, com CORS liberado): busca por
 * ticker ou nome e o último preço. Só vai para fora o que se digita na busca; os
 * preços vêm da lista inteira, sem dizer quais ativos a carteira tem. Os dos EUA
 * ficam no fim do arquivo.
 */
export type AtivoBolsa = { ticker: string; nome: string; preco: number | null; tipo: string }

const LISTA = 'https://brapi.dev/api/quote/list'

type Linha = { stock: string; name?: string | null; close?: number | null; type?: string; subType?: string | null }

const TIPOS: Record<string, string> = {
  fii: 'FII',
  stock: 'Ação',
  unit: 'Unit',
  etf: 'ETF',
  bdr: 'BDR',
  'fi-infra': 'FI-Infra',
  'fi-agro': 'Fiagro',
  fidc: 'FIDC',
  fip: 'FIP',
}

/** Grupo do ativo como no MyProfit, a partir do tipo da B3. */
export const GRUPO_DO_TIPO: Record<string, string> = {
  FII: 'Fundos Imobiliários',
  Ação: 'Ações',
  Unit: 'Ações',
  ETF: 'ETF',
  BDR: 'BDR',
  'FI-Infra': 'FI-Infra',
  Fiagro: 'Fiagro',
}

const paraAtivo = (l: Linha): AtivoBolsa => ({
  ticker: l.stock,
  nome: l.name?.trim() || l.stock,
  preco: typeof l.close === 'number' && l.close > 0 ? l.close : null,
  tipo: TIPOS[l.subType ?? ''] ?? TIPOS[l.type ?? ''] ?? '',
})

/** Até 8 ativos da B3 que batem com o texto, com o ticker exato primeiro. */
export async function buscarNaBolsa(texto: string, sinal?: AbortSignal): Promise<AtivoBolsa[]> {
  const q = texto.trim().toUpperCase()
  if (q.length < 2) return []
  const r = await fetch(`${LISTA}?search=${encodeURIComponent(q)}&limit=8`, { signal: sinal })
  if (!r.ok) throw new Error(`brapi ${r.status}`)
  const { stocks } = (await r.json()) as { stocks?: Linha[] }
  // Tickers fracionários (final F) só repetem o lote padrão.
  const lista = (stocks ?? []).filter((l) => !/\dF$/.test(l.stock)).map(paraAtivo)
  return lista.sort((a, b) => Number(b.ticker === q) - Number(a.ticker === q))
}

/** Último preço de todos os ativos da B3, por ticker (a lista vem em páginas de 2.000). */
export async function precosDaBolsa(): Promise<Map<string, number>> {
  const precos = new Map<string, number>()
  for (let pagina = 1; pagina <= 3; pagina++) {
    const r = await fetch(`${LISTA}?limit=2000&page=${pagina}`)
    if (!r.ok) throw new Error(`brapi ${r.status}`)
    const d = (await r.json()) as { stocks?: Linha[]; hasNextPage?: boolean }
    for (const l of d.stocks ?? []) {
      const a = paraAtivo(l)
      if (a.preco !== null) precos.set(a.ticker, a.preco)
    }
    if (!d.hasNextPage) break
  }
  return precos
}

/**
 * Ativos dos EUA (ações e ETFs) pelo Yahoo Finance, via o Worker do site (/api/eua,
 * worker/bolsa-eua.js), que só atende quem está logado. Vai para fora o texto da
 * busca ou os tickers em dólar, sem quantidades nem valores.
 */
async function chamarEua(caminho: string, sinal?: AbortSignal): Promise<unknown> {
  const { data } = await supabase.auth.getSession()
  const token = data.session?.access_token
  if (!token) throw new Error('sem sessão')
  const r = await fetch(caminho, { headers: { Authorization: `Bearer ${token}` }, signal: sinal })
  if (!r.ok) throw new Error(`eua ${r.status}`)
  return r.json()
}

/** Grupo do ativo dos EUA, como no MyProfit. */
export const GRUPO_EUA: Record<string, string> = { ETF: 'ETF USA', Ação: 'Ações EUA' }

export async function buscarNosEua(texto: string, sinal?: AbortSignal): Promise<AtivoBolsa[]> {
  const q = texto.trim()
  if (q.length < 1) return []
  const lista = (await chamarEua(`/api/eua/busca?q=${encodeURIComponent(q)}`, sinal)) as AtivoBolsa[]
  const alvo = q.toUpperCase()
  return lista.sort((a, b) => Number(b.ticker === alvo) - Number(a.ticker === alvo))
}

/** Último preço em US$ de cada ticker. */
export async function precosDosEua(tickers: string[]): Promise<Map<string, number>> {
  if (tickers.length === 0) return new Map()
  const d = (await chamarEua(`/api/eua/precos?t=${encodeURIComponent(tickers.join(','))}`)) as Record<string, number>
  return new Map(Object.entries(d))
}
