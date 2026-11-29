# Revisão da T-0019 (Claude): identidade visual do manual da marca

**Parecer: aprovada na rodada 2 (21/11/2026).** Mesclada no `develop`.

A T-0019 aplica ao design system as cores, o degradê e a fonte do manual da marca que o proprietário enviou em 21/11/2026. O logotipo oficial fica para quando chegarem os arquivos do Departamento de Publicidade e Promoção.

## Conferido pelo Claude

| Verificação | Resultado |
|---|---|
| Escopo (`scope-guard`) | ✅ 8 arquivos, todos no escopo da T-0019 |
| Lint, tipos, Prettier, OpenAPI, segredos | ✅ |
| Vitest | ✅ contratos 156, web 1.760, API 958 |
| Auditoria de dependências | ✅ sem vulnerabilidades (2ª tentativa: na 1ª, o servidor do npm não respondeu a tempo) |
| E2E com mocks e axe, com o build de produção e a Cabin baixada | ✅ 215 de 215 na rodada 2 |

## Rodada 1

- **Cores:** escalas `brand`, `aqua` e `slate` com as 7 cores exatas do manual. Os tons intermediários saem só dessas cores, misturadas com branco ou preto; a derivação está no relatório do Codex.
- **Tokens:** `--primary` e a barra lateral em `#15335e`, link e foco em `#0072a2`. No tema escuro, o primário é turquesa com texto azul-marinho.
- **Cores de estado:** `success`, `warning` e `danger` continuam, porque são funcionais.
- **Degradê:** `--brand-gradient` com as paradas do manual, só numa faixa de 4 px no cartão do login.
- **Fonte:** Cabin pelo `next/font/google`, nos pesos 400, 500, 600 e 700, com `await connection()` mantido.
- **Marca:** só em texto, "Saúde Livre" e "CRM · Gestão integrada", sem o selo dourado e sem desenho de símbolo. O bloco de texto troca pela imagem oficial de `public/brand/`.
- **Testes:** um teste novo para a marca e o teste de contraste atualizado.

Nenhum dourado nos arquivos do código.

**Achado na verificação do Claude:** 3 E2E com axe falharam, o mesmo caso em três larguras. No login escuro com o código do autenticador errado, o texto de erro `#ff9caf` ficava sobre o fundo do campo `#384b66`, com contraste de 4,49:1. O fundo ficou mais claro com os tokens novos.

## Rodada 2

- `.dark --destructive` passou a `#ffafbd`, o mesmo de `--danger`: o campo com erro ficou em 5,12:1.
- Nenhum outro par piorou. O teste de contraste ganhou o par composto, `--input` a 30 % sobre `--card`, e os estados do botão destrutivo.

## Observações sem bloqueio

- No tema escuro, o texto do botão destrutivo **em hover** fica abaixo de 4,5:1 sobre o cartão (4,18:1) e o popover (3,88:1). É o padrão do `components/ui/button` (fundo `destructive/30`), fora do escopo, e a rodada 2 melhorou os dois números. Fica para uma tarefa de componentes.
- O logotipo oficial, o favicon e a aprovação das telas pelo Departamento de Publicidade e Promoção dependem do proprietário. O manual exige essa aprovação para todo layout com o logotipo.
