# Roteiro 11 — Importação de planilhas

> **Situação:** implementada em 01/12/2026 (ADR-0033), com a tela em 02/12/2026 (T-0057), esperando a homologação do proprietário. É uma parte da migração do SuaERPWeb.
> **Onde testar:** só no sistema local, com a rede de demonstração ([preparação](README.md#2-preparar-o-ambiente)). Nunca no ccasaude.com.

## Objetivo

Conferir que o Administrador da rede cadastra fornecedores enviando uma planilha pela tela, e que:

- a conferência mostra uma prévia antes de gravar qualquer coisa;
- as linhas com problema aparecem só com o número da linha e o motivo, sem os dados da planilha;
- "Cadastrar" grava em segundo plano, pelo mesmo caminho do cadastro feito à mão;
- a mesma planilha enviada de novo não duplica nada;
- só uma importação fica aberta por vez na rede;
- a planilha de pacientes é recusada fora da rede real, sem perder a tela;
- tudo fica na auditoria, sem o conteúdo da planilha.

## Quem testa

- **Administrador** (`admin@rede-demo.test`): é o único papel com **Importar planilhas**.
- **Gerente Teste Maceió** (`gerente.mcz@exemplo.test`), só no passo 4, para conferir que outro papel não importa.

## Antes de começar

- O sistema local ligado (`pnpm dev`), a rede de demonstração e as pessoas de teste criadas ([preparação](README.md#2-preparar-o-ambiente)).
- O Administrador com a unidade ativa **Demo Maceió - Ponta Verde**.
- A importação fica só na memória do sistema. Se o `pnpm dev` for desligado no meio, a importação aberta some e é preciso enviar de novo; o que já foi cadastrado fica.
- Não use planilha real. Os nomes, os e-mails e os CNPJs abaixo são inventados.

## Passo a passo

### Parte A — Preparar as planilhas

1. Crie a planilha de fornecedores. Abra o **TextEdit**, crie um documento novo e cole o texto abaixo, sem mudar nada:

   ```
   Nome;telefone;E-mail;Nome;Razão Social;CNPJ
   Ana Contato Teste;(82) 3333-4455;ana@exemplo.test;Fictícia Norte;Distribuidora Fictícia Norte Ltda;45.678.901/0001-75
   Bruno Contato Teste;(81) 99876-5432;bruno@exemplo.test;Vacinas Inventadas;Vacinas Inventadas Comércio Ltda;23.456.789/0001-95
   Carla Contato Teste;(71) 3222-1100;carla.sem.arroba.exemplo.test;Imaginários;Imunológicos Imaginários Ltda;34.567.890/0001-30
   Daniel Contato Teste;(85) 3111-2200;daniel@exemplo.test;Errado;CNPJ Errado Teste Ltda;12.345.678/0001-00
   ```

   É o formato da planilha que a rede usa: o primeiro "Nome" é o contato (o representante) e o segundo, o nome fantasia. As linhas 2, 3 e 4 são fornecedores válidos; a linha 4 tem um e-mail inválido (sem @); a linha 5 tem um CNPJ com o dígito errado.

   Para salvar:
   - no menu Formatar, escolha a opção de converter em texto simples (`Cmd+Shift+T`);
   - em Arquivo → Salvar, dê o nome `fornecedores-teste.csv`, escolha a Mesa e, na codificação, "Unicode (UTF-8)";
   - se o TextEdit perguntar pela extensão, fique com `.csv`.

   Atalho pelo Terminal, que cria o mesmo arquivo na Mesa de uma vez:

   ```bash
   cat > ~/Desktop/fornecedores-teste.csv <<'FIM'
   Nome;telefone;E-mail;Nome;Razão Social;CNPJ
   Ana Contato Teste;(82) 3333-4455;ana@exemplo.test;Fictícia Norte;Distribuidora Fictícia Norte Ltda;45.678.901/0001-75
   Bruno Contato Teste;(81) 99876-5432;bruno@exemplo.test;Vacinas Inventadas;Vacinas Inventadas Comércio Ltda;23.456.789/0001-95
   Carla Contato Teste;(71) 3222-1100;carla.sem.arroba.exemplo.test;Imaginários;Imunológicos Imaginários Ltda;34.567.890/0001-30
   Daniel Contato Teste;(85) 3111-2200;daniel@exemplo.test;Errado;CNPJ Errado Teste Ltda;12.345.678/0001-00
   FIM
   ```

   - **Esperado:** na Mesa, o arquivo `fornecedores-teste.csv` (e não `fornecedores-teste.csv.txt`). Aberto de novo no TextEdit, ele tem as 5 linhas, sem formatação. O sistema aceita o CSV em UTF-8 ou no formato do Excel em português (Windows-1252), separado por `;`, `,` ou tabulação. Quem usar o Numbers pode montar as 6 colunas e exportar em Arquivo → Exportar para → CSV; o separador que ele usar, vírgula ou ponto e vírgula, é aceito.
2. Crie, do mesmo jeito, a planilha de pacientes do teste de recusa, com o nome `pacientes-teste.csv`:

   ```
   CLICODIGO;CLINOME
   1;Pessoa Fictícia Teste
   ```

   Ou pelo Terminal:

   ```bash
   printf 'CLICODIGO;CLINOME\n1;Pessoa Fictícia Teste\n' > ~/Desktop/pacientes-teste.csv
   ```

   - **Esperado:** o arquivo `pacientes-teste.csv` na Mesa. Ele nunca vira cadastro: o sistema recusa a planilha de pacientes antes de ler o conteúdo.

### Parte B — A tela

3. Como Administrador, abra **Administração → Importar planilhas**.
   - **Esperado:** o título **Importar planilhas**, com "Envie a planilha, confira a prévia e cadastre. A conferência não grava nada." e as regras: "Até 5 MB e 10.000 linhas, em .xlsx (Excel) ou .csv. Uma importação por vez na rede.", "A prévia vale por 30 minutos. Enviar de novo não duplica os cadastros." e o aviso de que o arquivo fica só na memória. Dois cartões:
     - **Pacientes**, com "Relatório de pacientes do SuaERPWeb (colunas CLICODIGO, CLINOME…)" e "Os cadastros ficam na unidade Demo Maceió - Ponta Verde";
     - **Fornecedores**, com "Planilha com Nome (contato), telefone, E-mail, Nome (fantasia), Razão Social e CNPJ" e "CNPJ já cadastrado é pulado, sem alterar".

     Cada cartão tem **Escolher o arquivo de pacientes** (ou **de fornecedores**) e o botão **Enviar**, desabilitado até escolher um arquivo.
4. Numa janela anônima, entre como **Gerente Teste Maceió** e abra <http://localhost:3100/importar-planilhas>.
   - **Esperado:** o menu do Gerente não tem **Importar planilhas**, e a página mostra só "Esta área é do Administrador da rede." Feche a janela.

### Parte C — Pacientes: recusados fora da rede real

5. Como Administrador, no cartão **Pacientes**, escolha `pacientes-teste.csv` e clique em **Enviar**.
   - **Esperado:** no cartão, a mensagem "O servidor ainda não está preparado para dados reais de pacientes. Siga os passos de "Antes de dados reais" do roteiro de produção antes de importar pacientes. A planilha de fornecedores pode ser enviada." O cartão continua na tela, com **Enviar**. Nenhuma importação é aberta, nenhum paciente é cadastrado, e o cartão **Fornecedores** continua liberado.

### Parte D — Fornecedores: conferência, prévia e cadastro

6. No cartão **Fornecedores**, escolha `fornecedores-teste.csv` e clique em **Enviar**.
   - **Esperado:** "Planilha enviada. Conferindo…" e, por alguns segundos, o selo **Conferindo a planilha**, com a barra de progresso ("… de 4 linhas"). Logo depois, o selo passa a **Prévia pronta — confira e cadastre**, com o nome do arquivo e "Enviada por … em …".
7. Confira a prévia.
   - **Esperado:** "A prévia vale até …", com o horário 30 minutos depois da conferência. O quadro **Prévia · nada foi cadastrado** mostra **Linhas** 4, **Novos** 3, **Já cadastrados** 0 e **Inválidos** 1; em **Motivos das linhas inválidas**, "CNPJ inválido" 1; em **Campos descartados**, "E-mail inválido (descartado)" 1. Os botões são **Cadastrar** e **Cancelar**.
8. Confira as **Linhas com problema**.
   - **Esperado:** "Só o número da linha e os motivos, sem os dados da planilha." A tabela tem **Linha** e **Motivos**: linha 4, "E-mail inválido (descartado)" (a Carla entra, sem o e-mail); linha 5, "CNPJ inválido" (o Daniel fica de fora). A linha 1 é o cabeçalho. Nenhum nome, CNPJ, telefone ou e-mail da planilha aparece.
9. Clique em **Baixar a lista (CSV)** e abra o arquivo baixado com o TextEdit.
   - **Esperado:** um arquivo `importacao-fornecedores-…-problemas.csv` em Downloads, com as linhas `linha;motivos;descricao`, `4;email;E-mail inválido (descartado)` e `5;cnpj_invalido;CNPJ inválido`. De novo, nenhum dado da planilha.
10. Olhe o cartão **Pacientes**.
    - **Esperado:** o campo do arquivo e o **Enviar** estão desabilitados, com "Há uma importação aberta na rede. Cadastre, cancele ou espere terminar antes de enviar outra." Só uma importação fica aberta por vez na rede.
11. Numa aba nova, abra **Suprimentos → Fornecedores** e procure por `Fictícia`.
    - **Esperado:** a "Distribuidora Fictícia Norte Ltda" ainda não existe: a conferência não grava nada.
12. Volte à aba da importação, clique em **Cadastrar** e, na janela, em **Confirmar cadastro**.
    - **Esperado:** a janela **Cadastrar pela planilha?** diz "Cadastra 3 fornecedores novos pelo sistema. O que já existe não muda. Não dá para desfazer pela tela.", com **Voltar** e **Confirmar cadastro**. Depois: "Cadastro iniciado.", o selo **Cadastrando** e "Cadastrando… não feche esta página para acompanhar. A carga continua mesmo se fechar." Em poucos segundos, o selo **Concluída** e "Cadastro concluído."
13. Confira o resultado.
    - **Esperado:** o quadro **Resultado do cadastro**, com **Linhas** 4, **Novos** 3, **Já cadastrados** 0 e **Inválidos** 1, e as mesmas linhas 4 e 5 em **Linhas com problema**. O cartão volta a mostrar **Escolher o arquivo de fornecedores**, e o cartão **Pacientes** é liberado.
14. Na aba de **Fornecedores**, limpe a busca e atualize a página.
    - **Esperado:** três fornecedores novos, ativos: "Distribuidora Fictícia Norte Ltda" (Fictícia Norte · 45.678.901/0001-75), "Imunológicos Imaginários Ltda" (Imaginários · 34.567.890/0001-30) e "Vacinas Inventadas Comércio Ltda" (Vacinas Inventadas · 23.456.789/0001-95). O "CNPJ Errado Teste Ltda" não entrou. O contato não aparece na lista, só no detalhe.
15. Abra a "Distribuidora Fictícia Norte Ltda" e depois a "Imunológicos Imaginários Ltda".
    - **Esperado:** em **Detalhes do fornecedor**, a primeira tem **Contato comercial** "Ana Contato Teste", **E-mail comercial** "ana@exemplo.test" e **Telefone comercial** "(82) 3333-4455". A segunda tem o contato "Carla Contato Teste", o telefone "(71) 3222-1100" e **E-mail comercial** "Não informado": o e-mail inválido foi descartado, e o fornecedor entrou sem ele.

### Parte E — A mesma planilha de novo

16. Em **Importar planilhas**, envie de novo o `fornecedores-teste.csv`.
    - **Esperado:** a prévia mostra **Novos** 0, **Já cadastrados** 3 e **Inválidos** 1. Em **Linhas com problema**: linhas 2 e 3, "CNPJ já cadastrado na rede (pulado, sem alterar)"; linha 4, "CNPJ já cadastrado na rede (pulado, sem alterar); E-mail inválido (descartado)"; linha 5, "CNPJ inválido".
17. Clique em **Cancelar** e, na janela, em **Confirmar cancelamento**.
    - **Esperado:** a janela **Cancelar importação?** diz "Descarta a planilha. Nada foi cadastrado." Depois: "Importação cancelada.", o selo **Cancelada** e o texto "Cancelada."; o formulário volta. Em **Suprimentos → Fornecedores**, continuam os mesmos três, sem repetição. O fornecedor que já existe nunca é alterado pela planilha.
18. (Opcional, com o Excel ou o Numbers) Abra o `fornecedores-teste.csv` no programa, confira que as seis colunas ficaram separadas e salve uma cópia em `.xlsx` (no Numbers, Arquivo → Exportar para → Excel). Envie o `.xlsx` no cartão **Fornecedores** e depois clique em **Cancelar** → **Confirmar cancelamento**.
    - **Esperado:** a mesma prévia do passo 16: a planilha do Excel é lida como o CSV, e o número da linha é o mesmo que o Excel mostra.

### Parte F — O que o sistema recusa ou deixa vencer

19. Crie uma planilha com o cabeçalho errado, `cabecalho-errado.csv`, do mesmo jeito do passo 1, com estas duas linhas, e envie no cartão **Fornecedores**:

    ```
    Fornecedor;Documento
    Empresa Qualquer Teste Ltda;45.678.901/0001-75
    ```

    - **Esperado:** "A primeira linha da planilha não tem as colunas esperadas. Confira o cabeçalho e envie de novo. Faltam as colunas CNPJ e Razão social.", seguida do formato aceito ("Nome | telefone | E-mail | Nome | Razão Social | CNPJ", ou os cabeçalhos "Contato", "Nome fantasia", "Razão social", "CNPJ", "Telefone" e "E-mail"). Nenhuma importação é aberta.
20. (Opcional, leva 30 minutos) Envie o `fornecedores-teste.csv` mais uma vez, não clique em **Cadastrar**, espere mais de 30 minutos e recarregue a página.
    - **Esperado:** o selo **Vencida sem cadastrar** e "A prévia venceu sem cadastrar. Envie de novo." Os dois cartões voltam a aceitar planilha.

### Parte G — Auditoria

21. Abra **Administração → Auditoria**. Em **Ação**, escolha "Carga de planilha concluída", clique em **Aplicar filtros** e clique no nome da ação para ver os **Detalhes do evento**. Depois, volte a **Ação** para "Todos" e aplique de novo.
    - **Esperado:** o evento tem o Administrador como **Autor** e, em **Detalhes registrados**, o **Tipo** "Fornecedores", **Linhas** 4, **Novos** 3, **Já cadastrados** 0 e **Inválidos** 1. Na lista completa aparecem também "Carga de planilha iniciada" (com o **Formato** "CSV"), "Importação de planilha cancelada" (com a **Situação anterior** "Prévia pronta — confira e cadastre") e três "Fornecedor cadastrado". Nenhum evento traz o nome do arquivo nem um dado das linhas. A conferência e a recusa dos pacientes não geram evento.

## O que fica de fora

- **A carga dos pacientes reais.** A tela só aceita a planilha de pacientes na rede real, depois da lista "Antes de dados reais" do roteiro de produção (`DATA_ENVIRONMENT=real`). Antes disso, ela recusa como no passo 5. A carga de pacientes pela tela foi conferida só nos testes automáticos, com o relatório sintético do SuaERPWeb.
- **O comando `patients:import`** (ADR-0023), que carrega o relatório de pacientes pelo servidor, com o roteiro `infra/production/importar-pacientes.md`. Só quem tem acesso à VPS o roda, e só depois dos mesmos pré-requisitos.
- **A lista de pacotes do SuaERPWeb (P8)**, que depende de o proprietário enviar a lista atual.
- **Outros cadastros por planilha**, como vacinas, estoque ou financeiro: a tela só aceita pacientes e fornecedores.

## Registro

Ao terminar, mande ao Claude o resultado no formato do [README desta pasta](README.md#4-como-registrar-o-homologado).

**Referências técnicas:** `.ai/decisions/ADR-0033-importacao-de-planilhas-pela-tela.md` · `.ai/decisions/ADR-0023-importacao-de-pacientes-do-suaerpweb.md` · `.ai/reports/T-0057-review.md`.
