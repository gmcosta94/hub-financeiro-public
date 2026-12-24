import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'

// sinal.json: endereço e chave pública do banco para o Worker agendado que mantém o
// projeto do Supabase ativo (worker/manter-ativo.js). São os mesmos valores que já
// vão dentro do app; nada secreto.
function sinalDeVida(): Plugin {
  let env: Record<string, string> = {}
  return {
    name: 'sinal-de-vida',
    apply: 'build',
    configResolved(c) {
      env = c.env
    },
    generateBundle() {
      const url = env.VITE_SUPABASE_URL
      const chave = env.VITE_SUPABASE_ANON_KEY
      if (!url || !chave) return
      this.emitFile({ type: 'asset', fileName: 'sinal.json', source: JSON.stringify({ url, chave }) })
    },
  }
}

export default defineConfig({
  // Em desenvolvimento, /api/* vai para o Worker local (npx wrangler dev, porta 8787).
  server: { proxy: { '/api': 'http://localhost:8787' } },
  plugins: [
    react(),
    sinalDeVida(),
    // Torna o site instalável no iPhone/iPad (Compartilhar → Adicionar à Tela de Início).
    // O service worker guarda só os arquivos do app; os dados vêm sempre do banco.
    // A troca de versão é feita pelo app (src/lib/atualizacao.ts), quando nada está
    // sendo editado: por isso "prompt" e não "autoUpdate", que recarrega na hora.
    VitePWA({
      registerType: 'prompt',
      injectRegister: false,
      includeAssets: ['favicon.svg', 'apple-touch-icon.png'],
      manifest: {
        name: 'Hub Financeiro',
        short_name: 'Hub',
        lang: 'pt-BR',
        start_url: '/',
        display: 'standalone',
        background_color: '#f1f3f5',
        theme_color: '#0f766e',
        icons: [
          { src: 'icone-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icone-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icone-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
    }),
  ],
})
