# T-0110 — Parecer de revisão

**Tarefa:** lista de Pacientes com a busca junto (ADR-0073, contratos 0.96.0)
**Branch:** `feature/claude-layout-pacientes` · **Data:** 23/12/2026 · **Construída e revisada pelo Claude Code** (ADR-0051)
**Decisão:** aprovada tecnicamente. Juntar, publicar e ligar dependem do OK do proprietário. **Sem migração.**

Todo teste e toda captura usam pessoas fictícias. A produção não foi aberta, e nenhuma ficha real foi vista.

## 1. O que muda

Com `PATIENTS_LIST_REDESIGN_UNITS` ligada na unidade, `/pacientes` abre numa tela só: título com o total, busca, filtros e a lista. A busca procura também pelo
responsável e respeita os filtros. **Com a chave vazia, a tela é a de antes.** A rota nova da API existe nos dois casos, com as mesmas permissões, e ninguém a usa.

## 2. Os critérios do pedido, um a um

"Tela" é `apps/web/e2e/pacientes-lista.spec.ts` (18 testes, no Chrome e no Firefox). "Banco" é `pacientes-lista-real.spec.ts`, com a API e o PostgreSQL de verdade.
"API" é `apps/api/test/patients/patients-directory.e2e.test.ts`.

| Critério | Resultado | Prova |
|---|---|---|
| 1073 × 818, menu aberto: busca à vista e pelo menos 6 linhas | **7 linhas inteiras** (antes, 2) | Tela; `depois-lista-1073.png` |
| 1366 × 768 e 390 × 844 | 8 linhas; no celular, 5 cartões | Tela; capturas |
| Dois homônimos com nascimentos diferentes | Nascimento e idade em cada linha, também para leitor de tela | Tela, Banco |
| Duas crianças do mesmo responsável | Nome, nascimento, idade e por quem vieram | Tela, Banco, API |
| Nome longo e pessoa sem CPF | O nome quebra inteiro; "Sem CPF" por escrito | Tela |
| Unidade, situação, inicial e busca em sequência | Lista e contagem certas; um pedido por mudança | Tela, API |
| "Limpar filtros" volta ao padrão | Sim, inclusive o tamanho da página e o endereço | Tela |
| Ficha da 2ª página e volta | Mesma busca, página, altura e paciente em foco, pelo navegador e pelo link da ficha | Tela, Banco |
| Novo cadastro, busca avançada, paginação e endereços antigos | Continuam | Tela |
| Só com o teclado | Busca, filtros, letras, menu da linha e ficha; o foco não fica atrás do cabeçalho fixo | Tela |
| Sem sobreposição nem rolagem lateral | 11 larguras, de 375 a 1920 px | Tela |
| Falha de rede não parece falta de pacientes | Mensagem própria, "Tentar novamente" e o texto mantido | Tela |

Outros pontos do pedido:

| Ponto | Como ficou |
|---|---|
| Pausa de ~300 ms, Enter na hora, resposta antiga ignorada, volta à página 1 | Testado com relógio controlado e com resposta segurada no ar |
| Todos os registros autorizados, no servidor | Uma consulta para a página e o total. O item custa mais duas consultas, seja qual for o tamanho da página |
| Nunca o resultado anterior sob o filtro novo | As linhas e a contagem saem na hora |
| "Sem pendências" e "Não informado" | Separados; nada clínico é deduzido |
| Contraste, foco e tema escuro | axe sem falhas nas telas dos três tamanhos, com letras, menu, pendências e filtros abertos |
| Movimento reduzido | As animações param quando o sistema pede |

## 3. Verificações executadas

| Verificação | Resultado |
|---|---|
| Tipos, lint e formatação | Verdes (2 avisos antigos no lint do web, em arquivos que não mudaram) |
| Contratos | 60 arquivos, 792 testes, verdes |
| API, suíte inteira | 244 arquivos, 2.928 testes (46 ignorados). Na primeira passada, 8 falharam por falta de porta de rede ou por tempo, com a máquina sobrecarregada pelos navegadores. Repetidos sozinhos, os cinco arquivos passaram |
| Isolamento entre redes, com a rota nova | 10 de 10 |
| Componentes do web | 282 arquivos, 4.858 testes, verdes (15 da lista nova) |
| Lista nova, Chrome e Firefox | 36 de 36 |
| Lista nova, com a API e o banco de verdade | 20 de 20 (19 são a preparação do administrador) |
| Telas vizinhas com a chave **desligada** (pacientes, agenda, vendas, pacotes, menu, sessão, CRM, CEP e CPF) | 115 passaram; 22 pedem chaves de outras telas |
| As mesmas com a chave **ligada** | 113 passaram; 2 usavam as abas antigas. Um agora vale nas duas telas; o outro só vale na anterior, e o caminho dele está na lista nova |
| Como na Serraria (todas as telas novas e o PDV) e como na Ponta Verde (sem o PDV) | Verdes. Um teste de Empresas falhou com a máquina sobrecarregada e passou 3 vezes seguidas sozinho |
| Montagem do site com pouca memória, sem os testes, como na imagem | Passa com 1.800 MB e falha com 1.700. A anterior tinha o mesmo limite de baixo |
| Gitleaks | Nenhum vazamento |
| HawkScan | **Não executado:** falta a chave do serviço nesta máquina |

**Tempo da consulta,** neste computador, com pessoas fictícias. Metade são crianças com a mãe vinculada.

| Volume | p95 |
|---|---|
| 2.400 pessoas (perto da rede de hoje) | 20 a 43 ms |
| 60.000 pessoas | 43 a 149 ms |

## 4. Segurança e LGPD

- **Rede, unidade e permissões** vêm da sessão. A lista completa pede `patients.list` na unidade; sem ela, o termo é obrigatório e vêm até 50. Nenhum papel ganhou acesso.
- **O termo vai só no corpo do pedido.** Os testes procuram nome, CPF e telefone em todo endereço, título, histórico, console e armazenamento do navegador.
- **A auditoria** guarda o tipo do termo, a quantidade e os filtros. Um teste confere que o termo e os nomes não entram.
- **CPF sempre mascarado,** pela mesma função da lista anterior.
- **A memória da volta** é só da aba. É de um usuário, uma unidade e um conjunto de permissões, e some ao sair.
- Nenhuma dependência nova. Nenhum arquivo sensível do web mudou. Nenhum estilo global mudou.

## 5. Achados da revisão, já corrigidos

1. Depois de uma busca sem ninguém, a busca seguinte dizia "Nenhum paciente" antes da resposta.
2. Uma página que ficou vazia (depois de inativar o último dela) dizia que não havia pacientes.
3. Voltar da busca avançada podia mostrar, por um instante, a lista de uma busca anterior.
4. Quem recebe só 50 pessoas lia "50 pacientes encontrados" mesmo havendo mais. Agora lê "Mais de 50".
5. Um dos meus testes conferia a ausência do caminho repetido pelo nome errado e passaria sempre. Corrigido.

## 6. O que não foi verificado

- **No login do proprietário e com os dados de verdade:** a branch não foi publicada, e a regra é não abrir ficha real.
- **Em aparelho de verdade e com leitor de tela de verdade.** O celular foi conferido por tamanho de tela, e a leitura, pelos nomes acessíveis e pelo axe.
- **Safari.** Os testes usam Chrome e Firefox.
- **HawkScan,** pelo motivo acima.

## 7. Para quem integrar

- **Conflitos simples esperados:** `CHANGELOG.md`, versão dos contratos, `openapi.json` e tipos gerados (`pnpm contracts:openapi`), `DEVELOPMENT_STATUS.md`, `ROADMAP.md`,
  `ci.yml`, `supervise.sh`, `playwright.config.ts` e `(app)/layout.tsx` (uma linha de provedor).
- **`full-list.tsx`** passou a exportar a leitura do endereço, usada pelas duas telas. Quem retirar a tela anterior mantém essa parte.
- **A CI** ganhou dois passos no grupo `comercial`.
- **Publicar não muda nada para a recepção** até ligar a chave. Roteiro: `docs/pacientes/ATIVACAO.md`.
