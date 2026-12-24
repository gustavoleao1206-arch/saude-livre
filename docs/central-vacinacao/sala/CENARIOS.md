# Sala de vacinação: os 12 critérios de aceite, com o esperado e o obtido

Executados em 23/12/2026, na branch `feature/claude-central-premium` (T-0111, ADR-0074), com pessoas, vendas e lotes fictícios. Nada foi ao DATASUS, ao WhatsApp, ao caixa ou
ao estoque de verdade.

**Onde cada prova está:**

- **Servidor:** `apps/api/test/vaccination-center/` (API com o PostgreSQL de teste). `room` é o arquivo novo; os outros já existiam e foram repetidos.
- **Telas:** `apps/web/tests/vaccination-center/room.test.tsx` (componentes).
- **Navegador:** `apps/web/e2e/sala-vacinacao.spec.ts` (Chrome e Firefox, com a API fictícia). O número do critério está no nome de cada teste.
- **Caminho real:** `apps/web/e2e/sala-vacinacao-real.spec.ts` (navegador, API e banco de teste, com recepção e duas pessoas da enfermagem em sessões separadas).

| Nº | Esperado | Obtido | Provas |
|---|---|---|---|
| 01 | As sete áreas funcionam; links, perfis, ações e exportações preservados; dados iguais antes e depois | ✅ As sete áreas abrem pelo menu, por endereço salvo e por voltar e avançar. Os atalhos da venda e da agenda levam à mesma dose. A função a função está em [`PARIDADE.md`](./PARIDADE.md). Os 112 vínculos da base de teste são **idênticos** antes e depois da migração e numa cópia restaurada | navegador, servidor, `conferencia.sql` |
| 02 | 1073 × 817 e 1366 × 768 com o menu aberto, 768 × 1024 e 390 × 844. Quatro atendimentos completos na primeira. Nomes longos, teclado e toque, sem sobreposição | ✅ Nos quatro tamanhos, as sete áreas e o painel cabem sem rolagem lateral, sem texto cortado por cima de outro e sem falha de acessibilidade (axe, WCAG 2.2 AA). Em 1073 × 817 cabem quatro linhas completas, entre 60 e 72 px, com a busca e a ação principal à vista. A altura vale também para "Em atendimento" e "A chegar", com nome e vacina longos; só passa disso o nome longo de quem tem dois atendimentos no dia. O caminho inteiro funciona só com o teclado, e o foco volta à linha de origem. O tema escuro foi conferido em 1073 × 817 e 390 × 844, com o mesmo resultado | navegador |
| 03 | Vazio, sem resultado, erro, queda da rede, sem permissão e envio desligado são estados diferentes. A pessoa fora da 1ª página é achada. A resposta antiga não aparece depois de trocar a unidade | ✅ Seis mensagens e ações diferentes. Na queda da rede, a fila fica na tela com a hora dela e o aviso; nenhum erro vira zero. A busca é no servidor. A resposta atrasada da unidade anterior é descartada | navegador, telas, servidor (`queue`, `room`) |
| 04 | Chegada registrada duas vezes = um atendimento. Início em duas sessões = só uma assume. A espera continua ao recarregar. A atualização preserva o painel | ✅ A segunda chegada é recusada e a linha é uma só. No banco de verdade, com dois inícios ao mesmo tempo, um vale e o outro recebe o nome de quem assumiu. Registrar e encerrar no mesmo instante também não se travam: um vale, e o outro vê a situação nova. A espera vem da hora do servidor. A cada 20 segundos a fila muda sem mexer na busca, no foco, na rolagem nem no que se digita | servidor (`room`), navegador, caminho real |
| 05 | Homônimos e duas crianças do mesmo responsável: cada um com a sua identificação e as suas doses | ✅ Nascimento, idade e código em cada linha, e o código do atendimento quando a pessoa está em dois. O painel mostra só as doses da pessoa aberta | navegador, telas, servidor (`room`) |
| 06 | Três doses contratadas e processadas duas vezes = 3 itens. Agendar e reservar a primeira conta uma vez. Aplicar só ela deixa duas | ✅ 3 itens depois da repetição, uma marcada e duas pendentes; aplicada a primeira, restam duas, e o pacote mostra o mesmo | servidor (`queue`, `room`), navegador, caminho real |
| 07 | Duas vacinas: confirmar uma e reenviar depois da perda da resposta = uma aplicação, uma baixa, um registro oficial e um evento | ✅ No banco de verdade, com a resposta derrubada de propósito: a tela confere e encontra a gravação, houve **um** envio, saiu uma dose do lote e a segunda vacina continuou em aberto. A mesma chave ou outra chave não criam o segundo registro | servidor (`room`, `dose`), navegador, caminho real |
| 08 | A última dose disputada não deixa saldo negativo. Lote vencido, bloqueado, incompatível, em quarentena ou de outra unidade é recusado. Falha na gravação e recuperação | ✅ Uma conclui, a outra é recusada e o saldo fica em zero. Todos os lotes impróprios são recusados com a causa. Se o lote acabou no meio da conferência, a tela volta à escolha sem escolher outro sozinha. Sem saber se gravou, ela não orienta nova dose, nem depois de recarregar. Se outra pessoa registrou a mesma dose, a tela não mostra sucesso: diz quem foi e pede para avisar a gerência | servidor (`dose`), navegador, telas |
| 09 | Venda numa unidade e aplicação na outra: permitida e bloqueada conforme a regra | ✅ Bloqueada antes da confirmação, com o motivo, quando a rede não permite. Permitida: baixa no lote de quem aplicou, sem venda, cobrança ou nota nova. Em "Todas as unidades", iniciar pede a unidade em que a dose vai ser aplicada | servidor (`dose`), navegador |
| 10 | Retorno com e sem regra aprovada; reagendar, faltar e cancelar | ✅ Sem regra aprovada, "para revisão", sem data inventada. Com regra aprovada, a data sugerida vem com a versão da regra. Os três passos não consomem a dose, guardam o histórico e cancelam o lembrete antigo. Encerrar com dose em aberto leva a marcar outra data | servidor (`returns`), navegador |
| 11 | DATASUS desligado, fora do ar, com recusa e reprocessamento | ✅ Desligado: "Envio desligado", o registro interno vale, a pendência fica guardada e nenhum pedido sai. Fora do ar: o envio espera. Recusa: vira erro com o motivo. Reprocessar não repete aplicação, baixa nem registro. **Com o serviço simulado** | servidor (`records`, `room`), navegador |
| 12 | Reimprimir, carteira, intercorrência, retificar e repetir a retificação; voltar à interface anterior sem perder histórico | ✅ Reimprimir e registrar reação não mexem no estoque. A correção repetida é uma alteração só, com o original, o motivo e quem fez. Depois de atender na sala nova, a Central anterior e a tela Aplicações mostram os mesmos registros | servidor (`records`), navegador, caminho real |

## A referência antes e depois

[`conferencia.sql`](../conferencia.sql) lista cada vínculo da Central, um por linha: dose → venda → item → pessoa → horário → aplicação → lote → registro oficial → receita.
Compara item a item, não só totais, e não escreve nome, CPF nem lote de ninguém.

1. **Antes da migração** e **depois dela**, no mesmo banco de teste: 112 linhas, nenhuma diferença.
2. **Cópia de segurança restaurada** em outro banco: 112 linhas, nenhuma diferença, com as 190 migrações, o isolamento por rede ligado e as três políticas da tabela nova.

## O que estes testes não provam

- O envio de verdade ao DATASUS: o serviço é simulado, e o credenciamento é outra entrega.
- O WhatsApp de verdade: o canal é simulado e continua desligado.
- A impressora e o leitor de código da clínica: só a tela de impressão e a digitação do código.
- As regras do calendário vacinal: dependem da aprovação do responsável técnico.
- A migração nos dados de produção: o roteiro de antes e depois está em [`README.md`](./README.md).
- O uso por leitor de tela por uma pessoa: foi conferido por ferramenta (axe) e pelo teclado.
- A varredura de segurança com o HawkScan: falta a chave nesta máquina.
