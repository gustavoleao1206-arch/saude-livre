# T-0063 — Revisão do Claude (rodadas 1 e 2, 03/12/2026)

**Parecer:** aprovada na rodada 2. A base é o backend da etapa 1 do ADR-0037 (contratos 0.39.0).

## Base

A branch base é `feature/claude-leitura-documentos`. Nela estão:
- as rotas `POST /finance/titles/read-document`, `GET /finance/titles/read-document/status` e `POST /suppliers/cnpj-lookup`;
- o código de pagamento no título;
- o limite mensal da IA nas configurações;
- a fachada `document-reading-data.ts`: o XML lido no navegador e o código de barras da foto;
- os mocks e a API fictícia do E2E.

## Escopo

`scope-guard --base feature/claude-leitura-documentos`: 10 arquivos, todos no escopo de `.ai/scope/T-0063.json`.
- **Novos:** `document-reader.tsx` e três arquivos de teste, com 34 cenários na rodada 1 e mais 4 na rodada 2.
- **Alterados:** `titles.tsx`, `recurring.tsx`, `suppliers.tsx`, `admin/settings/security.tsx` e um teste antigo do CNPJ duplicado.

## Rodada 1

O que foi aprovado:
- **Contas a pagar:**
  - o botão "Ler documento" só aparece com `finance.write`;
  - o arquivo é conferido antes do envio;
  - os erros vêm do catálogo, e há "Preencher à mão";
  - o mesmo `TitleForm` abre preenchido, com "lido do documento" em cada campo lido e os avisos do contrato;
  - a categoria só entra se for de despesa ativa;
  - a leitura não grava nada: quem salva é o formulário de sempre, com a confirmação.
- **Código de pagamento:**
  - é conferido pelo contrato e completa o valor e o vencimento só quando estão vazios;
  - fica desligado no lançamento parcelado;
  - no detalhe aparece formatado, com "Copiar código" (só os dígitos) e a confirmação numa região `role="status"`;
  - na edição, o valor só vai quando o título está a conferir, e o código só na conta a pagar.
- **Despesa fixa:**
  - "Ler a conta do mês" no detalhe;
  - com a conta do mês já gerada, a escolha entre atualizá-la (a versão atual é buscada antes) e lançar avulsa;
  - uma resposta atrasada não reabre um diálogo fechado.
- **Fornecedor:**
  - a busca automática roda uma vez por CNPJ, e há o botão "Buscar pelo CNPJ";
  - o já cadastrado bloqueia o "Salvar" e leva ao cadastro;
  - a Receita só preenche campos vazios ou não editados;
  - há a situação, a cidade/UF e a origem simulada;
  - o 429 mostra a espera;
  - a resposta de outro CNPJ é ignorada.
- **Configurações:**
  - "Leituras por IA por mês na rede", de 0 a 10.000, com o uso e o custo do mês;
  - o aviso quando a IA não está ligada no servidor;
  - o status é pedido só por quem tem `finance.write`.

O que foi recusado:
- **"Cadastrar este fornecedor" era um link para `/fornecedores?novo=1&cnpj=…`.** Havia dois problemas:
  - a navegação desmontava contas a pagar e o rascunho lido se perdia. Depois de cadastrar, o operador teria de ler o documento de novo, e numa foto isso gasta outra leitura por IA;
  - o CNPJ ia para a URL, contra a regra conferida pelo `finance-real.spec.ts` ("nenhum CNPJ em URL").

## Rodada 2 (`.ai/prompts/codex/T-0063-r2.md`)

- **O cadastro no mesmo diálogo.** "Cadastrar este fornecedor" virou um botão que abre o `SupplierForm` no diálogo "Conferir lançamento", com o CNPJ lido e a busca automática.
- **Ao salvar o fornecedor:**
  - o formulário do título volta com tudo o que foi digitado;
  - a contraparte vira o fornecedor novo, que já aparece na lista;
  - o aviso `supplier_not_registered` sai;
  - aparece "Fornecedor cadastrado." numa região `role="status"`.
- **"Voltar ao lançamento"** não perde nada.
- **Contas a pagar recarrega as opções** depois de salvar, e a próxima leitura já acha o fornecedor.
- **A abertura do cadastro pela URL saiu de `suppliers.tsx`.** Nenhum `href` leva CNPJ.

## Segurança e LGPD

- O arquivo e o rascunho ficam só na memória da tela: nada vai para console, storage ou URL.
- O XML da NF-e é lido no navegador e não vai à API.
- A foto vai como os próprios bytes, com o `Content-Type`.
- O fornecedor só é cadastrado por quem tem `suppliers.manage`.
- A busca pelo CNPJ não grava nada; o cadastro continua auditado no `POST /suppliers`.

## Acessibilidade

- Os campos lidos têm o rótulo com "lido do documento" e a ajuda ligada por `aria-describedby`.
- Os erros aparecem com `role="alert"` e os estados com `role="status"`.
- O foco acompanha a troca entre o título e o fornecedor.
- Os botões são de texto, e o seletor de arquivo é um `input` com rótulo.

## Verificação

- **`pnpm check` na worktree do Codex (rodada 1), no `sl_integ_test`:**
  - contratos 336, web 3.006, API 1.555 (30 ignorados);
  - o scope guard contra a `develop` acusa os arquivos da branch base, como esperado; contra a base, passou.
- **Rodada 2:** web 3.010 (168 arquivos), lint, tipos e prettier, conforme o relatório do Codex.
- **Na branch da leitura, depois da junção:** ver o "Resultado" abaixo.

## E2E (Claude)

`e2e/finance-real.spec.ts`, "conta a pagar pelo documento":
- o Financeiro envia o PDF sintético de um boleto;
- a API o lê de graça, sem IA;
- o lançamento abre com valor, vencimento e código lidos, e as três marcas "lido do documento";
- o Financeiro completa a contraparte, a descrição e a categoria e lança;
- o título guarda o código, e o detalhe o mostra com "Copiar código";
- o teste "nenhum CNPJ em URL" continua valendo para a fila toda.

## Resultado

Preenchido na junção.
