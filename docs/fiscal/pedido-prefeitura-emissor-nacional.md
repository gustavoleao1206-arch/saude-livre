# Pedido à prefeitura: liberar o emissor nacional da NFS-e

Modelo para o proprietário ou o contador enviar à Secretaria da Fazenda de Maceió (ADR-0049, pergunta 1). Os dados da empresa entram na hora do
envio e não ficam no repositório.

---

**Assunto:** Liberação do emissor nacional da NFS-e (API da Sefin Nacional) para empresa do Lucro Real

À Secretaria Municipal da Fazenda de Maceió,

A empresa **[razão social]**, com os estabelecimentos **[CNPJ da Matriz]**, inscrição municipal **[número]**, e **[CNPJ da Filial]**, inscrição
municipal **[número]**, presta serviços de vacinação, é tributada pelo Lucro Real e hoje emite suas notas pelo GISS Online.

O sistema de gestão da empresa está preparado para emitir a NFS-e pela API da Sefin Nacional, com certificado digital A1. Pela regra E0039 dos
leiautes nacionais, a Sefin Nacional recusa a nota quando o município não está parametrizado para os emissores públicos nacionais. Por isso,
pedimos:

1. A liberação do município (código IBGE 2704302), ou destes dois estabelecimentos, para emitir pela API da Sefin Nacional, primeiro na Produção
   Restrita (testes) e depois em produção.
2. Se ainda não for possível, a data prevista e a norma que vai tratar da migração do GISS Online para o emissor nacional.
3. A confirmação dos dados do serviço de vacinação nesse emissor:
   - código de tributação nacional 04.03.03 (item 4.03 da lista de serviços);
   - código de tributação municipal, se o município exigir;
   - alíquota do ISS, e se a base do ISS em 2027 inclui a CBS e o IBS;
   - série e número inicial da DPS, para continuar sem repetir as notas já emitidas no GISS Online.
4. A orientação sobre as notas já emitidas no GISS Online no mês da mudança e sobre o cancelamento e a substituição delas.

Contato: **[nome]**, **[telefone]**, **[e-mail]**.

---

## Depois da resposta

- Liberado: enviar a nota de teste de cada CNPJ (Fiscal, Configuração fiscal, Integrações) e conferir que a E0039 não aparece mais.
- Negado ou sem prazo: a emissão continua pelo GISS Online. Integrar o GISS pede nova decisão do proprietário.
