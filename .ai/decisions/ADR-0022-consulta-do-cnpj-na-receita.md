# ADR-0022 — Consulta do cartão CNPJ na Receita (BrasilAPI) e o endereço das unidades

- **Status:** aceito (28/11/2026)
- **Decisões do proprietário (28/11/2026):**
  - o relatório cadastral de Gestão › Relatórios mostra "os dados do cartão CNPJ";
  - os dados vêm por **consulta automática na Receita**, e não digitados;
  - o provedor é a **BrasilAPI, gratuita** (escolhida entre ela e a Consulta CNPJ do Serpro, paga);
  - o endereço existe também **em cada unidade**, preenchido à mão.
- **Documento:** `.ai/architecture/M12-relatorios.md`, seção 17.
- **Contratos:** 0.21.0.

## Contexto

O cadastro do CNPJ tem só o número, a razão social, o nome fantasia e a situação no sistema. O cartão CNPJ tem mais:
- o endereço;
- a atividade principal e as secundárias (CNAE);
- a situação na Receita e a data dela;
- a data de abertura, a natureza jurídica e o porte.

A rede tem duas unidades no mesmo CNPJ, em endereços diferentes.

## Decisão

### 1. Provedor (`CNPJ_LOOKUP_PROVIDER`), no padrão da consulta de CPF (ADR-0012)

| Valor | Quando | Comportamento |
|---|---|---|
| `simulated` | **padrão fora de produção**; recusado em produção | dados fictícios e determinísticos, sem chamada externa. O endereço e os nomes dizem "Simulado" |
| `brasilapi` | **padrão em produção** | `GET https://brasilapi.com.br/api/cnpj/v1/{cnpj}`, sem chave. Usa os dados abertos do CNPJ da Receita, atualizados uma vez por mês |
| `disabled` | quando se quiser desligar | a consulta responde indisponível; o cadastro segue como está |

- **Só a API consulta.** O navegador nunca fala com o provedor. Vai só o CNPJ, que é dado público de pessoa jurídica.
- **Tempo máximo de 5 s.** Fora do ar, limite de uso (429), erro ou tempo esgotado: `legal_entity.receita_unavailable` (503), e o cadastro não muda.
- **User-Agent genérico (`cnpj-lookup/1.0`).** O Cloudflare da BrasilAPI recusa (403) o `fetch` do Node sem ele (conferido em 28/11/2026, na primeira consulta real). O nome não identifica a clínica, a rede nem quem consulta.
- **CNPJ inexistente na Receita** (404 do provedor): `legal_entity.receita_not_found` (422).
- **CNPJ alfanumérico** (formato novo da Receita): a BrasilAPI ainda não o consulta, e a resposta é indisponível.
- **A resposta do provedor é validada.** Fora do formato esperado, conta como indisponível.

### 2. O que se guarda (LGPD: só dados da empresa)

**Nos campos novos de `legal_entities`:**
- o endereço: logradouro, número, complemento, bairro, CEP, município e UF;
- o CNAE principal (código e descrição) e os secundários;
- a situação cadastral e a data dela;
- a data de abertura, a natureza jurídica e o porte;
- **a data e a fonte da última consulta.**

**Não se guarda:**
- **o quadro de sócios e administradores (QSA)**, que traz nomes de pessoas físicas. Ele é descartado na leitura da resposta;
- o telefone e o e-mail do cartão, que costumam ser do contador ou do sócio.

A razão social e o nome fantasia do cadastro **não são trocados** pela consulta. A tela mostra o que a Receita tem quando os dois diferem.

### 3. Rota

- `POST /legal-entities/:id/receita-refresh` (`admin.units.manage`, de rede, como o resto do cadastro de CNPJ): consulta e grava os campos numa transação, e devolve o `LegalEntity`.
- A consulta roda **antes** da transação, como a do CPF.
- Auditoria `legal_entity.receita_refreshed`, com a fonte, a situação e a lista dos campos que mudaram.

### 4. Endereço da unidade

- Campos novos em `units`: logradouro, número, complemento, bairro e CEP. A cidade e a UF já existem.
- Preenchidos à mão no cadastro da unidade (`POST /units` e `PATCH /units/:id`), com auditoria em `unit.updated`, como o resto.
- A tela pode sugerir o endereço do CNPJ.

### 5. Relatório

O relatório `registry` ("Cadastro das empresas e unidades") de Gestão › Relatórios lê do cadastro. Ele não consulta a Receita.
- **Por CNPJ:** os dados do cartão.
- **Por unidade:** o endereço da unidade e o CNPJ dela.

É dado de pessoa jurídica: nenhum dado de paciente.

## Consequências

- **Positivas:**
  - sem custo e sem contrato;
  - os dados vêm da fonte oficial;
  - a atualização é sob demanda, com a data visível.
- **Negativas:**
  - os dados abertos têm até um mês de atraso;
  - a BrasilAPI é um serviço comunitário, sem garantia de funcionamento: fora do ar, só se tenta de novo;
  - a API passa a ter uma saída para a internet (só o CNPJ vai).
- **A rever:**
  - o Serpro (pago, em tempo real), se o atraso ou a disponibilidade pesarem;
  - o CNPJ alfanumérico, quando a BrasilAPI o aceitar.
