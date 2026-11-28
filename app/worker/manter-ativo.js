// Worker do site: os arquivos do app saem direto dos assets (dist/); este código só
// roda no horário agendado (triggers.crons em wrangler.jsonc).
//
// O plano gratuito do Supabase pausa o projeto depois de uma semana sem atividade no
// banco. Algumas vezes por dia, o Worker chama manter_ativo(), que só anota a hora da
// chamada (migration 20261128000001_sinal_de_vida.sql). Endereço e chave pública do
// banco vêm de sinal.json, gerado no build com os mesmos valores que já vão no app.

export default {
  fetch(request, env) {
    return env.ASSETS.fetch(request)
  },

  scheduled(_controller, env, ctx) {
    ctx.waitUntil(pingar(env))
  },
}

export async function pingar(env, buscar = fetch) {
  const arquivo = await env.ASSETS.fetch(new Request('https://assets.local/sinal.json'))
  if (!arquivo.ok) throw new Error(`sinal.json não encontrado (${arquivo.status})`)
  const { url, chave } = await arquivo.json()
  const cabecalhos = { apikey: chave, 'Content-Type': 'application/json' }
  // Chave no formato antigo (JWT) também vai no Authorization; a nova (sb_publishable_) não.
  if (chave.startsWith('eyJ')) cabecalhos.Authorization = `Bearer ${chave}`
  const resposta = await buscar(`${url}/rest/v1/rpc/manter_ativo`, { method: 'POST', headers: cabecalhos, body: '{}' })
  if (!resposta.ok) throw new Error(`manter_ativo falhou: ${resposta.status}`)
  return resposta.json()
}
