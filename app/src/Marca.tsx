// Símbolo do Galeão: moeda de latão com a vela de um barco (docs/09-identidade-visual.md).
// O mesmo desenho está em public/favicon.svg e nos ícones do PWA.
export function SimboloGaleao() {
  return (
    <svg viewBox="0 0 72 72" aria-hidden="true">
      <rect width="72" height="72" rx="20" fill="#1f4a3e" />
      <circle cx="36" cy="36" r="22" fill="#b98b2f" />
      <circle cx="36" cy="36" r="17.5" fill="none" stroke="#f7efdd" strokeWidth="1.5" />
      <path d="M37 22 L37 44 L48 44 Z" fill="#f7efdd" />
      <path d="M34 26 L34 44 L25 44 Z" fill="#f7efdd" />
      <path d="M24 47 L48 47 L44 51 L28 51 Z" fill="#f7efdd" />
    </svg>
  )
}

// Ícones das abas do menu lateral, em traço, na cor do texto (currentColor).
const TRACOS: Record<string, React.ReactNode> = {
  paineis: (
    <>
      <rect x="3" y="3" width="7" height="9" rx="1.5" />
      <rect x="14" y="3" width="7" height="5" rx="1.5" />
      <rect x="14" y="12" width="7" height="9" rx="1.5" />
      <rect x="3" y="16" width="7" height="5" rx="1.5" />
    </>
  ),
  lancamentos: <path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" />,
  orcamento: (
    <>
      <rect x="4" y="5" width="16" height="15" rx="2" />
      <path d="M4 10h16M9 3v4M15 3v4" />
    </>
  ),
  resultados: <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />,
  projetos: (
    <>
      <circle cx="12" cy="12" r="9" />
      <circle cx="12" cy="12" r="5" />
      <circle cx="12" cy="12" r="1" />
    </>
  ),
  carteira: (
    <>
      <path d="M3 17l6-6 4 4 8-8" />
      <path d="M15 7h6v6" />
    </>
  ),
}

export function IconeAba({ aba }: { aba: string }) {
  return (
    <svg
      className="icone"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {TRACOS[aba]}
    </svg>
  )
}
