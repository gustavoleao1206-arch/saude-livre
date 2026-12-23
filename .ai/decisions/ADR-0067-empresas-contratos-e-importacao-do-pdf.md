# ADR-0067 — Empresas e contratos: importação do contrato em PDF, preço por vigência e tela nova

- **Situação:** aceita e pronta na branch `feature/claude-empresas-contratos`. Pedido do proprietário de 22/12/2026. Não integrada nem publicada.
  As telas novas entram **desligadas** (`COMPANIES_REDESIGN_UNITS`).
- **Apoia-se em:** M05 2.4.9 (empresas e contratos), ADR-0016 (pacotes), ADR-0025 (central de avisos), ADR-0037 e ADR-0064 (leitura de documentos),
  ADR-0055 (receita na dose), ADR-0057 (retenções), ADR-0062 a ADR-0065 (liberação por unidade).
- **Não muda:** o CNPJ da empresa é imutável, o contrato encerrado ou cancelado é final, as vendas feitas guardam o próprio preço, as permissões
  (`companies.read` por unidade e `companies.manage` de rede) e o cadastro manual.

## 1. O problema

O contrato chega em PDF e alguém redigita empresa, prazos e preços. O cadastro atual guarda uma lista de preços por contrato, sem vigência, uma
unidade só e nenhum documento. No contrato ativo nada muda, nem por aditivo. Pacote não entra no contrato.

## 2. Decisões

1. **A leitura é local.** O texto do PDF é lido com a posição de cada palavra (`pdf-layout.ts`, numa linha de execução à parte). A página escaneada passa pelo
   Tesseract, quando ligado (`DOCUMENT_OCR=tesseract`). Contrato **não vai para serviço externo nem para IA** nesta entrega.
2. **Cada campo lido carrega a origem:** documento, página, trecho e a caixa na página. Sem origem, o campo não é "Extraído do PDF". CPF nunca é extraído, e
   aparece mascarado nos trechos.
3. **O papel da parte vem da cláusula** (contratante, contratada, conveniada, credenciada) e dos CNPJs da rede, nunca da ordem no texto. CNPJ da rede
   é sempre a prestadora. Mais de uma candidata: a pessoa escolhe.
4. **Ausência não vira informação.** Unidade ativa, hoje, 30 dias, uma parcela e percentuais zerados aparecem como "Padrão do sistema". Sem fim escrito, o campo
   fica "Não localizado". Prazo indeterminado exige o trecho. Valor fora da faixa fica visível e pede decisão, sem ajuste.
5. **A importação é um registro próprio e retomável** (`company_contract_imports`), com os documentos (`company_contract_documents`), a leitura de cada um e as
   correções da pessoa em separado. Reler, trocar ou anexar um arquivo refaz a junção e preserva as correções.
6. **Confirmar é uma transação só:** empresa (nova ou vinculada), contrato, unidades, condições, tabela de preços e documentos. O contrato nasce
   **rascunho**. A ativação mantém as travas de antes e passa a pedir outra pessoa (item 27). Repetir a confirmação devolve o mesmo resultado.
7. **O mesmo arquivo não entra duas vezes** (SHA-256 por rede): o reenvio devolve a importação que já existe ou o contrato criado por ela.
8. **O preço tem vigência** (`company_contract_price_tables` e `company_contract_price_items`). Cada tabela é um retrato completo: aditivo parcial copia o que não
   mudou. A lista antiga (`company_contract_prices`) continua valendo como a tabela inicial do cadastro manual. Vale a tabela aprovada mais nova que
   já começou; nenhuma linha antiga é alterada.
9. **Um contrato, várias unidades** (`company_contract_units`). Sem linhas, atende só a unidade responsável, como hoje.
10. **Aditivo só vale com a aprovação de outra pessoa** (`companies.manage`), porque muda o que é cobrado. A aprovação grava os termos e a tabela na mesma
    transação, e o banco só aceita mudar o contrato ativo por esse caminho. Termo com data futura só vale a partir dela.
11. **Quem paga define o uso no caixa.** Contrato pago pela empresa: venda à empresa, faturada, como hoje. Convênio pago pelo beneficiário: venda à
    pessoa, no caixa, com o preço do contrato. Quem vende confirma a elegibilidade, o preço do convênio não soma outro desconto e cada item guarda
    o contrato e a tabela de onde veio o preço.
12. **Pacote do contrato aponta para o módulo Pacotes.** O preço é o total do pacote. Dose avulsa e pacote são linhas separadas e nunca se convertem uma na outra.
13. **Prazos viram avisos** na central (ADR-0025), calculados na hora a partir dos termos confirmados, com responsável e link para a ficha. "Aditivo 30 dias antes
    de 31/12/2027" avisa em 01/12/2027. O sistema **nunca renova sozinho**.
14. **O documento original fica em área privada:** RLS, fora do papel de leitura (`sl_readonly`), aberto só por `companies.manage` e com registro na auditoria. O nome do
    arquivo vai em cabeçalho, nunca na URL. Log e auditoria levam só metadados.
15. **O PDF aparece na tela com o `pdfjs-dist` 6.5.438** (Mozilla, Apache-2.0, publicado em 01/11/2026). O leitor do navegador não destaca o trecho e não abre
    no celular. O arquivo do programa é servido pelo próprio site; a política de segurança da página (CSP) não muda.
16. **O limite do corpo no site subiu de 10 MB para 16 MB** (`experimental.proxyClientMaxBodySize`). Acima do limite, o Next corta o arquivo sem avisar, e um
    contrato de 12 MB chegaria pela metade. Quem recusa continua sendo a API, em 15 MB. Vale para qualquer pedido que passa pelo proxy: o custo é até 6 MB a mais
    de memória por envio simultâneo.
17. **Escolha recusada em definitivo não segura a fila.** Na conferência, cada campo é gravado sozinho. Se o servidor recusa um valor, a tela avisa e grava o resto.
    Vale também para uma linha de preço.
18. **Os aditivos entram em ordem de data.** Um aditivo não vale antes do início do contrato, do último aditivo aprovado nem da última tabela aprovada. Sem isso,
    um aditivo atrasado apagaria, sem ninguém ver, o que o mais novo mudou. A conferência já avisa, antes de confirmar.
19. **Tabela com fim não deixa o contrato sem preço.** Quando a tabela mais nova termina, volta a valer a anterior que ainda não terminou.
20. **Quem lança o aditivo não aprova.** Conta quem confirmou a importação. Quem só anexou o PDF pode aprovar o que outra pessoa conferiu e confirmou: são
    sempre duas pessoas.
21. **A conta lançada guarda a multa e os juros do dia do lançamento.** Aditivo aprovado depois, mesmo com data de antes, não muda a conta.
22. **A correção de preço acompanha a linha, não a posição.** O nome da linha vem do que ela diz (item, tipo, doses e unidade), sem o preço. Reler o PDF ou trocar o arquivo
    leva só as correções das linhas que continuam iguais. A linha corrigida que sumiu na releitura fica, com aviso.
23. **A releitura pior não apaga a boa.** Se a nova leitura falha ou lê menos páginas, fica a anterior, com o motivo na tela.
24. **O direito ao convênio é conferido por pessoa.** Trocar quem paga ou quem recebe a dose pede outra confirmação, e a venda guarda quem confirmou.
25. **A fila do reconhecimento de imagem é a mesma de Contas a pagar.** Uma página por vez, para não pesar no servidor. O arquivo trocado, retirado ou descartado
    para de ser lido na hora.
26. **A chave do aviso visto aceita `companies:`.** A regra antiga do banco recusava o lote inteiro quando havia um aviso de contrato no meio.
27. **Ativar o contrato também é de outra pessoa** (decisão do proprietário, 23/12/2026). Quem lançou ou alterou o rascunho não ativa: conta quem criou o contrato, à mão ou pela
    importação, e todos que editaram, mesmo que outra pessoa tenha mexido depois. É a mesma regra dos pedidos de compra.
    - A lista de quem editou (`editor_ids`) só cresce. A API recusa com `contract.self_approval`, e um gatilho do banco recusa também.
    - Mudar a retenção na fonte ou o responsável pelos avisos não conta como edição: não muda preço nem condição.
    - Vale na tela nova e na anterior, nas duas unidades, sem depender de `COMPANIES_REDESIGN_UNITS`. Contrato já ativo não muda.
    - Alternativa recusada: deixar o administrador da rede ativar o próprio contrato quando está sozinho. O contrato muda o que é cobrado, e a exceção tiraria o sentido da regra.
    - Custo: a rede precisa de duas pessoas ativas com o papel Administrador da rede ou Financeiro. Com só duas, quem confere não corrige: pede a correção a quem lançou. A tela avisa
      antes de salvar.

## 3. O que a importação não faz

Não movimenta caixa, estoque, contas a receber nem nota. Não ativa contrato, não renova, não decide item ambíguo do catálogo.
