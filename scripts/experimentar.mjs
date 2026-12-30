#!/usr/bin/env node
// Sobe o Galeão inteiro no seu computador, com dados fictícios, e abre no navegador.
//
//   node scripts/experimentar.mjs            com dados fictícios
//   node scripts/experimentar.mjs --zerado   sem eles, para começar do seu jeito
//   node scripts/experimentar.mjs --parar    desliga o banco e guarda o que você fez
//
// Precisa de Docker (aberto) e Node 22 ou mais novo. O Supabase CLI é baixado pelo npx se
// não estiver instalado. Rodar de novo é seguro: os dados fictícios só entram em
// banco vazio, e nada aqui apaga o que já existe nem toca em banco na nuvem.
import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const EMAIL = 'teste@hub.local'
const TABELA_DE_CONTEUDO = 'lancamento' // vazia = pode receber os dados fictícios
const COLUNAS_DO_MEMBRO = 'user_id, nome, papel'
const VALORES_DO_MEMBRO = `'$ID', 'Teste local', 'editor'`
// O app usa só banco, API e login. O resto do Supabase fica desligado, para poupar memória.
const DESLIGADOS = 'studio,realtime,storage-api,imgproxy,mailpit,postgres-meta,edge-runtime,logflare,vector,supavisor'

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..')
const opcoes = new Set(process.argv.slice(2))
const windows = process.platform === 'win32'

const parar = (mensagem) => { console.error(`\n${mensagem}`); process.exit(1) }
const passo = (texto) => console.log(`\n→ ${texto}`)
// No Windows, npm e npx são .cmd e só abrem pelo shell. Nenhum argumento daqui tem espaço.
function rodar(comando, args, { mostrar = false, entrada } = {}) {
  const r = spawnSync(comando, args, {
    cwd: raiz, encoding: 'utf8', input: entrada, shell: windows, maxBuffer: 64 * 1024 * 1024,
    stdio: [entrada === undefined ? 'inherit' : 'pipe', mostrar ? 'inherit' : 'pipe', mostrar ? 'inherit' : 'pipe'],
  })
  return { ok: r.status === 0, saida: r.stdout ?? '', erro: r.stderr ?? String(r.error ?? '') }
}

// ---------- O que precisa existir ----------
if (Number(process.versions.node.split('.')[0]) < 22) parar(`O Node é o ${process.versions.node}. Instale o 22 ou mais novo: https://nodejs.org`)
if (!rodar('docker', ['info']).ok) parar('O Docker não respondeu. Instale e abra o Docker Desktop (https://docker.com) e rode de novo.')
const temCli = rodar('supabase', ['--version']).ok
const supabase = (args, o) => temCli ? rodar('supabase', args, o) : rodar('npx', ['--yes', 'supabase@3', ...args], o)

const projeto = readFileSync(join(raiz, 'supabase/config.toml'), 'utf8').match(/^project_id = "([^"]+)"/m)[1]

if (opcoes.has('--parar')) {
  if (!supabase(['stop'], { mostrar: true }).ok) parar('Não consegui desligar o banco.')
  process.exit(0)
}

// ---------- Banco ----------
passo('Subindo o banco. Na primeira vez o Docker baixa as imagens (cerca de 5 GB em disco); depois leva segundos.')
if (!supabase(['start', '-x', DESLIGADOS], { mostrar: true }).ok) parar('O banco não subiu. O motivo está nas linhas acima.')

const sql = (texto) => {
  const r = rodar('docker', ['exec', '-i', `supabase_db_${projeto}`, 'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-qAt'], { entrada: texto })
  if (!r.ok) parar(`O banco recusou um comando:\n${r.erro}`)
  return r.saida.trim()
}

if (opcoes.has('--zerado')) {
  passo('Banco sem dados fictícios, como pedido.')
} else if (sql(`select exists (select 1 from public.${TABELA_DE_CONTEUDO});`) === 't') {
  passo('O banco já tem conteúdo. Deixei como está.')
} else {
  passo('Carregando os dados fictícios.')
  sql(readFileSync(join(raiz, 'scripts/dados_ficticios.sql'), 'utf8'))
}

// ---------- Usuário de teste ----------
const estado = Object.fromEntries(
  [...supabase(['status', '-o', 'env']).saida.matchAll(/^([A-Z_]+)="?([^"\r\n]*)"?/gm)].map((m) => [m[1], m[2]]),
)
if (!estado.API_URL || !estado.ANON_KEY || !estado.SERVICE_ROLE_KEY) parar('Não consegui ler o endereço e as chaves do banco local.')

const arquivoEnv = join(raiz, 'app/.env.local')
const envAtual = existsSync(arquivoEnv) ? readFileSync(arquivoEnv, 'utf8') : ''
let senha = envAtual.match(/^TESTE_SENHA=(.+)$/m)?.[1].trim()
const existe = sql(`select exists (select 1 from auth.users u join public.membro m on m.user_id = u.id where u.email = '${EMAIL}');`) === 't'

if (!existe || !senha) {
  passo('Criando o usuário de teste.')
  senha = randomBytes(6).toString('hex')
  sql(`delete from auth.users where email = '${EMAIL}';`)
  const r = await fetch(`${estado.API_URL}/auth/v1/admin/users`, {
    method: 'POST',
    headers: { apikey: estado.SERVICE_ROLE_KEY, Authorization: `Bearer ${estado.SERVICE_ROLE_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: EMAIL, password: senha, email_confirm: true }),
  })
  const usuario = await r.json()
  if (!r.ok) parar(`Não consegui criar o usuário: ${JSON.stringify(usuario)}`)
  sql(`insert into public.membro (${COLUNAS_DO_MEMBRO}) values (${VALORES_DO_MEMBRO.replace('$ID', usuario.id)});`)
}
writeFileSync(arquivoEnv, `# Gerado por scripts/experimentar.mjs — banco LOCAL. Não versionar.
VITE_SUPABASE_URL=${estado.API_URL}
VITE_SUPABASE_ANON_KEY=${estado.ANON_KEY}
# Login de teste (só existe no banco local):
TESTE_EMAIL=${EMAIL}
TESTE_SENHA=${senha}
`)

// ---------- App ----------
passo('Instalando o app.')
if (!rodar('npm', ['--prefix', 'app', 'install', '--no-fund', '--no-audit'], { mostrar: true }).ok) parar('O npm não conseguiu instalar o app.')

console.log(`
Pronto. O navegador vai abrir na tela de entrada:

   e-mail  ${EMAIL}
   senha   ${senha}

Ctrl+C fecha o app. Para desligar o banco: node scripts/experimentar.mjs --parar
`)
const app = spawn('npm', ['--prefix', 'app', 'run', 'dev', ...(process.env.SEM_NAVEGADOR ? [] : ['--', '--open'])], { cwd: raiz, stdio: 'inherit', shell: windows })
for (const sinal of ['SIGINT', 'SIGTERM']) process.on(sinal, () => app.kill(sinal))
app.on('exit', (codigo) => process.exit(codigo ?? 0))
