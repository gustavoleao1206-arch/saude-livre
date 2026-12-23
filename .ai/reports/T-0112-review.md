# T-0112 — Parecer de revisão

**Tarefa:** Envio ao DATASUS: a tela da matriz (ADR-0075, sem mudança de contrato)
**Branch:** `feature/claude-datasus-matriz` · **Data:** 23/12/2026 · **Construída e revisada pelo Claude Code** (ADR-0051)
**Decisão:** aprovada tecnicamente. Juntar, publicar e ligar dependem do OK do proprietário. Não tem migração.

**Nada foi transmitido à RNDS, nem à homologação, e nenhuma conexão real foi testada.** Os testes de tela usam uma API fictícia, com dados inventados. Isso não vale
como homologação.

## 1. O que muda

Na unidade matriz, com a chave `OFFICIAL_RECORDS_MATRIX_UNITS` ligada:

- **O alto da tela responde se dá para enviar agora,** com o motivo e uma ação. Ambiente, conexão e última confirmação ficam em segundo plano.
- **Quatro totais filtram a fila.** Repetir o clique desfaz.
- **A fila** tem uma ação principal por linha; as outras ficam no menu.
- **O painel** diz a situação em linguagem simples e o próximo passo. O identificador da RNDS só aparece com aceite em produção.
- **A configuração** mostra só a matriz, com o que a equipe resolve separado do que depende de liberação.

**Com a chave vazia, como nasce, nada muda.** Na filial, nada muda mesmo com `*`.

**O envio continua por unidade.** A centralização é de apresentação: cada dose sai com o CNES, a credencial e o certificado de quem aplicou (ADR-0075, seção 2).

## 2. Os oito cenários

"Tela" é `apps/web/e2e/envio-matriz.spec.ts`, no navegador. "Componente" é `apps/web/tests/official-records/matrix.test.tsx`.

| # | Cenário | O que ficou provado | Onde |
|---|---|---|---|
| 1 | Matriz bloqueada e sem aplicações | O motivo e "Ver pendências da matriz" na primeira tela; quatro zeros lidos; "Ainda não há doses registradas neste período" | Tela e componente |
| 2 | Apresentações pendentes e sem aplicações | Os totais ficam em zero. O problema aparece no diagnóstico do catálogo, com o atalho da unidade certa | Tela e componente |
| 3 | Homologação, produção, falha e dados antigos | Só a produção confirma. A falha não vira fila zerada: os números ficam, com a hora e o aviso, até uma leitura dar certo | Tela e componente |
| 4 | Fila com situações diversas | Totais, busca, período e filtros batem com o número de linhas. O painel devolve o foco e a rolagem, também só pelo teclado e com Esc | Tela |
| 5 | Quem não administra | Só consulta: sem configuração, sem diagnóstico e sem decisão. O endereço da configuração mostra a tela de sem acesso, e nada é lido | Tela e componente |
| 6 | Matriz e filial fictícias | A tela só abre na matriz. "Todas as unidades" filtra sem trocar a unidade. Na filial, a tela de sempre e nenhuma gravação | Tela e componente |
| 7 | Claro e escuro em 1440, 1070, 768 e 390 px | Sem rolagem lateral, sem corte e sem título encoberto, com a verificação automática de acessibilidade | Tela |
| 8 | Central, configuração e volta | A Central abre a fila certa. A configuração mostra a matriz, e a volta mantém os filtros | Tela |

## 3. A filial não mudou

- **Retrato antes e depois.** O HTML de nove telas da filial (lista, painel e configuração, para dois perfis, e a tela anterior) foi guardado antes de qualquer mudança e
  comparado no fim: idêntico, byte a byte.
- **Teste permanente.** A lista e a configuração da filial saem iguais com a chave ligada e vazia, e nenhuma chamada de gravação acontece.
- **Diff.** Nada mudou em `apps/api`, `packages/contracts` e migrações. Nenhuma variável do envio mudou.

## 4. Verificações executadas

| Verificação | Resultado |
|---|---|
| `pnpm typecheck`, `pnpm lint`, `pnpm format:check` | Verdes (2 avisos antigos no lint do web, sem erro) |
| Componentes do web, todos | 281 arquivos, 4.863 testes, verdes. Destes, 26 são novos, da tela da matriz |
| Os oito cenários, na versão de produção | Chrome 13 e Firefox 13, verdes |
| Envio (T-0103) e Central, com a chave vazia e com a chave numa unidade que não é matriz | 36 e 36, verdes, no Chrome |
| Catálogo, com a chave vazia; Catálogo e Central, com `*` | 31 e 49, verdes, no Chrome |
| API: aplicações, Envio ao DATASUS e Central, em bancos próprios | 15 arquivos, 111 testes, verdes |
| Memória da montagem, do zero e sem os testes, como na imagem | Passa com 1.800 MB (o servidor usa 2.048) |
| gitleaks | Nenhum segredo |
| CI da branch | Ver a nota de entrega: roda depois deste parecer |
| HawkScan | **Não executado:** falta a chave do serviço nesta máquina |

## 5. Segurança e LGPD

- **Quem é matriz** é decidido no servidor, pela sessão. A chave só escolhe a tela: não dá permissão, e a API continua conferindo cada pedido.
- **No endereço** só vão códigos e ids. O texto da busca fica na memória da página. O teste confere o endereço, o título e o armazenamento do navegador.
- **Quem perde o acesso** deixa de ver o que já tinha sido lido.
- **Trocar de unidade** recomeça a tela. O teste confere que nenhum nome da outra unidade sobra.
- Nenhuma dependência nova, nenhum arquivo sensível do web e nenhum estilo global mudaram.
- O repositório é público: só há nomes, CNPJs e números inventados. O CNPJ citado na especificação não entrou.

## 6. Achados da revisão, já corrigidos

1. Com o menu aberto em 1.070 px, a tabela passava da borda, e o botão da linha ficava para fora. O prazo agora desce para baixo da situação.
2. Depois do primeiro clique em "Atualizar", a atualização automática também acendia o botão. Agora só a leitura pedida pela pessoa o acende.
3. Sem credencial cadastrada, o controle de ligar o envio não dizia tudo o que faltava. Agora diz, ao lado dele.
4. Um id novo do React mudava o HTML da configuração da filial. Trocado por um id fixo, e o retrato voltou a ser idêntico.
5. A situação, os títulos das colunas e os filtros aplicados tinham 12 px, abaixo dos 14 px pedidos. Aumentados só nesta tela, com um teste que mede a fila.

## 7. Limitações e o que não foi verificado

- **A centralização é de apresentação.** Uma credencial da matriz que envie doses da filial não existe e depende de decisão (ADR-0075, seção 2).
- **A última tentativa** não aparece na lista, só no painel: a API não a traz na lista.
- **O atalho do catálogo** é próximo, não igual, ao diagnóstico. A tela avisa.
- **"Matriz"** é deduzida do CNPJ. Não há um campo próprio no cadastro.
- **Não verificado:** a RNDS de verdade, a homologação, o login do proprietário no site no ar, leitor de tela com uma pessoa e o HawkScan.

## 8. Entrega visual e etapas técnicas para a produção

A lista do que falta para o envio funcionar, que não é tela, está em `docs/envio-datasus/MATRIZ.md`. Esta entrega não avança nenhuma delas.

## 9. Arquivos

**Novos:** `apps/web/src/features/official-records/matrix/` (15 arquivos), `apps/web/src/mocks/official-records/matrix.ts`, `apps/web/e2e/envio-matriz.spec.ts`,
`apps/web/tests/official-records/matrix.test.tsx`, este parecer, o ADR-0075, a ficha T-0112, `docs/envio-datasus/MATRIZ.md` e três capturas.

**Alterados no site:** `features/official-records/{entry,panel,settings}.tsx`, `app/(app)/layout.tsx`, `app/(app)/aplicacoes/envios/configuracao/page.tsx`,
`mocks/official-records/data.ts`.

**Alterados em testes e instalação:** `e2e/support/{env,fake-api}.ts`, `playwright.config.ts`, `.github/workflows/ci.yml`, `infra/production/{supervise.sh,README.md}`,
`.env.example`.

**Documentos:** `DEVELOPMENT_STATUS.md`, `ROADMAP.md`, `docs/envio-datasus/README.md`.

## 10. Para quem integrar

- **Conflitos esperados, simples:** `DEVELOPMENT_STATUS.md` (o bloco do topo), `ROADMAP.md` (linha do M08), a lista de variáveis do `supervise.sh`, do README da produção e do
  `.env.example`, os providers de `app/(app)/layout.tsx`, `FIREFOX_SPECS` no `playwright.config.ts` e o grupo `vacinas` da CI.
- **A CI ganhou um passo** no grupo `vacinas`, com os oito cenários no Chrome e no Firefox (cerca de 2 minutos).
- **A ficha está em `review/`.** Mover para `completed/` ao juntar.
