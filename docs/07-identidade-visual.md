# Identidade visual: Galeão, "Tinta e latão"

Decidido em 29/12/2026. O app passa a se chamar **Galeão**: a moeda de ouro do mundo bruxo e
também o navio que levava ouro pelo mar. O símbolo é uma moeda de latão com a vela de um barco
sobre um quadrado verde-escuro (`app/src/Marca.tsx`, `app/public/favicon.svg`, ícones do PWA).

As pranchas de referência (identidade, Painéis, Resultados, revisão no celular, opções de nome)
ficam num canvas de design privado do autor; este documento guarda as regras.

## Cores (tokens em `app/src/index.css`)

| Papel | Token | Claro | Escuro |
|---|---|---|---|
| Chão | `--fundo` | `#f2f4f2` | `#11171d` |
| Cartão | `--cartao` | `#ffffff` | `#1a222b` |
| Tinta | `--texto` | `#172230` | `#e6eaee` |
| Suave | `--suave` | `#5b6672` | `#a0aab4` |
| Agir (única cor de ação) | `--agir` | `#24456e` | `#93b4de` |
| O número que importa | `--latao-numero` | `#7a5a17` | `#e3be6e` |
| Melhor que o plano | `--receita` | `#2d7552` | `#7ccb9e` |
| Pior que o plano | `--alerta` | `#a8403a` | `#f0937f` |

Cores dos grupos do orçamento, na ordem da planilha (pontos, barras e gráficos, nunca botões):
Ganhos `--grupo-ganhos`, Poupança e Investimentos `--grupo-poupanca`, Metas `--grupo-metas`,
Custo de Vida `--grupo-custo`, Fora do Custo de Vida `--grupo-fora`.

As antigas cores por área (`--area-*`) continuam existindo, mas todas apontam para `--agir`.

## Tipografia

- Títulos e números em destaque: Space Grotesk (`--titulo`).
- Texto: Inter, com algarismos tabulares em todo o app.
- As duas fontes vêm empacotadas no app (`@fontsource`), sem chamada ao Google.

## Regras de limpeza

1. Uma cor de ação. O menu não tem uma cor por aba.
2. Explicação longa sai da tela e vai para um ⓘ ao lado do título.
3. Cabeçalhos em letra normal: jan, fev, Total. Nada de CAIXA ALTA.
4. Reais inteiros em tabela e cartão; centavos só no lançamento.
5. Um número em destaque por tela, em latão; o resto, em tinta ou cinza.
6. Cartões brancos, cantos de 16 px, sem borda colorida nem sombra.
7. Verde e tijolo são juízo (melhor ou pior que o plano), nunca categoria, e vêm com sinal.

## Gráficos

- Colunas de uma categoria ou de um grupo (Realizado × orçado, Gastos por categoria) usam a cor
  do grupo; o orçado vira um traço em tinta, para não brigar com a cor da coluna.
- Partes de um total (aportes de projetos por horizonte) são colunas empilhadas, não linhas
  com o total junto.
- Taxas que oscilam muito de um mês para outro (taxa de poupança) aparecem acumuladas no ano.
- Gráficos sem grupo (patrimônio, horizontes) seguem a paleta `--serie-*`, validada para
  daltonismo.

## O que já está no app e o que falta

Aplicado (29 e 30/12/2026): nome e símbolo, ícones do PWA, cores, fontes, menu lateral com
ícones, as sete regras, cores de grupo no Orçamento, em Resultados e nos gráficos dos Painéis.
Explicações dos quadros de Painéis, Projetos, Investimentos e Resultados atrás do ⓘ; avisos que
dependem do momento (filtro por meio de pagamento, meses previstos) continuam na tela.

Falta: o novo arranjo de Painéis das pranchas (sobra do mês e "para revisar" no topo).
