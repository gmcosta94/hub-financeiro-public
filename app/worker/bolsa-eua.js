// Ativos dos EUA para o app: busca por ticker ou nome e o último preço, pelo Yahoo
// Finance (sem chave). O Yahoo não libera chamada direto do navegador, então o app
// pergunta ao Worker, que repassa só o texto da busca ou os tickers — nunca
// quantidades ou valores — e só para quem está logado no app (a sessão do Supabase é
// conferida antes).
//
//   GET /api/eua/busca?q=vanguard  → [{ ticker, nome, tipo, preco }]
//   GET /api/eua/precos?t=VT,AAPL  → { VT: 149.89, AAPL: 342.43 }

const YAHOO = 'https://query1.finance.yahoo.com'
const CABECALHOS_YAHOO = { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' }
// Bolsas americanas no Yahoo (NYSE, Nasdaq, NYSE Arca, NYSE American, Cboe).
const BOLSAS_EUA = new Set(['NYQ', 'NMS', 'NGM', 'NCM', 'NAS', 'PCX', 'ASE', 'BTS'])
const TIPOS = { ETF: 'ETF', EQUITY: 'Ação' }
const TICKER = /^[A-Z][A-Z0-9.-]{0,9}$/

const json = (dados, status = 200) =>
  new Response(JSON.stringify(dados), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'private, max-age=300' },
  })

/** Sessão do app válida? Pergunta ao Supabase com o token que o app mandou. */
async function autenticado(request, env, buscar) {
  const token = (request.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')
  if (!token) return false
  const arquivo = await env.ASSETS.fetch(new Request('https://assets.local/sinal.json'))
  if (!arquivo.ok) return false
  const { url, chave } = await arquivo.json()
  const r = await buscar(`${url}/auth/v1/user`, { headers: { apikey: chave, Authorization: `Bearer ${token}` } })
  return r.ok
}

/** Último preço de cada ticker (spark do Yahoo, até 20 por chamada). */
export async function precos(tickers, buscar = fetch) {
  const saida = {}
  for (let i = 0; i < tickers.length; i += 20) {
    const lote = tickers.slice(i, i + 20)
    const r = await buscar(`${YAHOO}/v7/finance/spark?symbols=${lote.join(',')}&range=1d&interval=1d`, {
      headers: CABECALHOS_YAHOO,
    })
    if (!r.ok) throw new Error(`Yahoo ${r.status}`)
    const d = await r.json()
    for (const item of d?.spark?.result ?? []) {
      const p = item?.response?.[0]?.meta?.regularMarketPrice
      if (typeof p === 'number' && p > 0) saida[item.symbol] = p
    }
  }
  return saida
}

/** Até 8 ações e ETFs das bolsas americanas que batem com o texto, com o preço. */
export async function busca(texto, buscar = fetch) {
  const r = await buscar(
    `${YAHOO}/v1/finance/search?q=${encodeURIComponent(texto)}&quotesCount=15&newsCount=0&listsCount=0`,
    { headers: CABECALHOS_YAHOO },
  )
  if (!r.ok) throw new Error(`Yahoo ${r.status}`)
  const d = await r.json()
  const achados = (d?.quotes ?? [])
    .filter((q) => BOLSAS_EUA.has(q.exchange) && TIPOS[q.quoteType] && TICKER.test(q.symbol ?? ''))
    .slice(0, 8)
    .map((q) => ({ ticker: q.symbol, nome: q.longname || q.shortname || q.symbol, tipo: TIPOS[q.quoteType] }))
  const p = achados.length ? await precos(achados.map((a) => a.ticker), buscar) : {}
  return achados.map((a) => ({ ...a, preco: p[a.ticker] ?? null }))
}

export async function bolsaEua(request, env, buscar = fetch) {
  if (request.method !== 'GET') return json({ erro: 'método não aceito' }, 405)
  if (!(await autenticado(request, env, buscar))) return json({ erro: 'entre no app' }, 401)
  const url = new URL(request.url)
  try {
    if (url.pathname === '/api/eua/busca') {
      const q = (url.searchParams.get('q') ?? '').trim().slice(0, 40)
      return json(q.length < 1 ? [] : await busca(q, buscar))
    }
    if (url.pathname === '/api/eua/precos') {
      const tickers = [...new Set((url.searchParams.get('t') ?? '').toUpperCase().split(','))]
        .map((t) => t.trim())
        .filter((t) => TICKER.test(t))
        .slice(0, 60)
      return json(tickers.length ? await precos(tickers, buscar) : {})
    }
  } catch {
    return json({ erro: 'Yahoo Finance não respondeu' }, 502)
  }
  return json({ erro: 'não encontrado' }, 404)
}
