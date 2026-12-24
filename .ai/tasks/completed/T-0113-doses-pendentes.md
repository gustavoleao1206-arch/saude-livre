---
id: T-0113
titulo: Doses pendentes com o desenho da Central nova
branch: feature/claude-doses-pendentes
worktree: ../saude-livre-worktrees/doses-pendentes
base: develop@c302bea2
contrato: 0.97.0 (sem mudança)
depende_de: [T-0111]
criada_em: 2026-12-24
---

# T-0113 — Doses pendentes com o desenho da Central nova

## Objetivo
A recepção e a enfermagem acham a dose sem data ou atrasada e agem na mesma linha. Pedido do proprietário de 24/12/2026: a aba com layout bonito, moderno e premium.
É trabalho de apresentação: nenhuma regra, dado, permissão ou endereço muda.

## Arquivos reservados (trava)
`apps/web/src/features/applications/room/pending*`, `center/dose-queue.tsx`, `center/room.tsx`, `center/center.tsx`, o rodapé de `room/frame.tsx`, a massa fictícia em
`src/mocks/vaccination-center/store.ts`, `tests/vaccination-center/pending.test.tsx`, `e2e/sala-vacinacao.spec.ts` e `docs/central-vacinacao/sala/**`.

## Telas, estados e permissões
Aba "Doses pendentes" de `/aplicacoes`, só onde `VACCINATION_ROOM_REDESIGN_UNITS` está ligada. As permissões são as da fila de antes (`applications.read`,
`applications.write` ou `sales.read` com `appointments.manage`); cada botão continua dependendo da permissão da ação.
Estados: cheia, sem nenhuma dose, tudo com horário, recorte ou busca sem resultado, dose só em outra unidade, carregando, falha, atualização parada e sem permissão.

## Critérios de aceite
1. Os estados acima funcionam e cabem em 1366 × 768, 1073 × 817, tablet e celular, no claro e no escuro.
2. Fora da chave, a Central anterior é a mesma, imagem por imagem.
3. As outras abas da Central nova continuam iguais, fora o rodapé.
4. Testes de componente e de navegador (Chrome e Firefox), axe sem violação e CI verde.

## Testes
`pending.test.tsx` (componentes) e os casos `[T-0113]` de `sala-vacinacao.spec.ts`, que a CI já roda no grupo `vacinas`.

## Histórico
- 2026-12-24 — criada e construída; em revisão, esperando o OK do proprietário para juntar e publicar
- 2026-12-24 — CI verde nos 9 grupos (um na segunda tentativa); juntada e publicada com o OK do proprietário (publicação 164, `4788c67f`)
