import { randomUUID } from 'node:crypto';
import { parsePaymentCode } from '@sl/contracts';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import type { TestBrowser } from './auth-app.js';
import { inTenant } from './auth-fixtures.js';
import { activateAsOther } from './company-contracts.js';
import { createOwnerClient } from './db.js';
import { boletoBarcode, syntheticPdf } from './documents.js';
import { chave, type Familia } from './patients.js';

/**
 * (Etapa 4a) Configuração comercial e financeira de uma rede, criada pela API pelo administrador:
 * alvos das provas de isolamento das rotas de vendas e financeiro.
 */
export interface Comercial {
  readonly servicoId: string;
  readonly servicoNome: string;
  readonly precoId: string;
  readonly contaBancoId: string;
  readonly cofreId: string;
  readonly categoriaId: string;
  readonly adquirenteId: string;
  /** Pedido de saldo inicial pendente no cofre. */
  readonly saldoInicialId: string;
  /** (C-13) Caixa da unidade com uma sessão aberta pelo administrador. */
  readonly caixaId: string;
  readonly sessaoId: string;
  /** Venda confirmada (mãe paga, filho recebe 2 doses), com um pagamento em dinheiro de R$ 300. */
  readonly vendaId: string;
  readonly itemId: string;
  readonly direitoId: string;
  readonly pagamentoId: string;
  /** Sangria de R$ 10 a receber no cofre. */
  readonly sangriaId: string;
  /** (0.16.0) Pedido de estorno da sangria, retirado pelo próprio operador (não trava a sessão). */
  readonly estornoCaixaId: string;
  /** Pedido de cancelamento (1 dose) pendente, com devolução em dinheiro no plano. */
  readonly pedidoId: string;
  /** Devolução pendente (gravada direto no banco: a aprovação exigiria outra pessoa). */
  readonly devolucaoId: string;
  /** (Etapa 4b) Empresa cliente (com contato) e contrato ativo da unidade, com preço da vacina. */
  readonly empresaId: string;
  readonly empresaNome: string;
  readonly empresaCnpj: string;
  readonly contratoId: string;
  /** (ADR-0067) Importação de um contrato em PDF e o documento dela. */
  readonly importacaoContratoId: string;
  readonly documentoContratoId: string;
  /** Aditivo esperando decisão (gravado direto no banco, por `semearAditivo`). */
  readonly aditivoContratoId: string;
  /** (Etapa 4b, parte 3) Conta a pagar manual em aberto (contraparte em texto, categoria de despesa). */
  readonly tituloId: string;
  /** (0.85.0) O arquivo original guardado nessa conta. */
  readonly arquivoDaContaId: string;
  /** ADR-0071: a conferência aberta, com um arquivo, e a conta com um boleto vinculado. */
  readonly conferenciaId: string;
  readonly arquivoDaConferenciaId: string;
  readonly boletoId: string;
  readonly mudancaId: string;
  /** (0.16.1) Despesa fixa mensal em rascunho (contraparte em texto, categoria de despesa). */
  readonly despesaFixaId: string;
  /** (Etapa 4b, parte 4) Baixa de um título manual a receber na conta bancária, a linha e uma transferência. */
  readonly baixaId: string;
  readonly linhaBaixaId: string;
  readonly transferenciaId: string;
}

async function created<T>(promise: Promise<{ status: number; body: unknown }>, what: string): Promise<T> {
  const res = await promise;
  if (res.status !== 201) throw new Error(`${what}: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body as T;
}

/** ADR-0071: um boleto vinculado à conta e, em outra conferência que fica aberta, um arquivo guardado. */
async function vincularBoleto(nav: TestBrowser, unitId: string, targetId: string, amount: string, rotulo: 'A' | 'B') {
  const enviado = async <T>(res: Promise<{ status: number; body: unknown }>, what: string): Promise<T> => {
    const { status, body } = await res;
    if (status !== 200) throw new Error(`${what}: ${String(status)} ${JSON.stringify(body)}`);
    return body as T;
  };
  const rascunho = await created<{ id: string; version: number }>(
    nav.post('/finance/boleto-drafts', { unitId, targetId }, chave()),
    'conferência de boletos',
  );
  const codigo = parsePaymentCode(
    boletoBarcode('2026-12-31', moneyCents(amount), (rotulo === 'A' ? '5' : '6').repeat(25)),
    '2026-12-03',
  );
  if (!codigo.ok) throw new Error('boleto sintético inválido');
  const previa = await enviado<{ version: number; planKey: string }>(
    nav.put(`/finance/boleto-drafts/${rascunho.id}`, {
      version: rascunho.version,
      targetId,
      rows: [{ id: randomUUID(), source: 'typed', code: codigo.digitableLine }],
    }),
    'prévia do boleto',
  );
  await enviado(
    nav.post(
      `/finance/boleto-drafts/${rascunho.id}/confirm`,
      { version: previa.version, planKey: previa.planKey, targetIds: [targetId] },
      chave(),
    ),
    'vínculo do boleto',
  );
  const compra = await enviado<{ parcels: { boleto: { id: string } }[]; operations: { id: string }[] }>(
    nav.get(`/finance/titles/${targetId}/obligation`),
    'compra com boleto',
  );
  const aberta = await created<{ id: string }>(
    nav.post('/finance/boleto-drafts', { unitId }, chave()),
    'conferência aberta',
  );
  const comArquivo = await enviado<{ files: { id: string }[] }>(
    nav.post(`/finance/boleto-drafts/${aberta.id}/files`, syntheticPdf({ lines: [`Boletos ${rotulo}`] }), {
      headers: { 'Content-Type': 'application/pdf', 'X-File-Name': 'boletos.pdf', ...chave().headers },
    }),
    'arquivo da conferência',
  );
  return {
    conferenciaId: aberta.id,
    arquivoDaConferenciaId: comArquivo.files[0]!.id,
    boletoId: compra.parcels[0]!.boleto.id,
    mudancaId: compra.operations[0]!.id,
  };
}
const moneyCents = (amount: string): number => Number(amount.replace('.', ''));

export async function semearComercial(
  nav: TestBrowser,
  rotulo: 'A' | 'B',
  unitId: string,
  legalEntityId: string,
  vacinaId: string,
  familia: Familia,
): Promise<Comercial> {
  const servicoNome = `Taxa domiciliar ${rotulo}`;
  const servico = await created<{ id: string }>(
    nav.post('/sale-services', { name: servicoNome }, chave()),
    'serviço vendável',
  );
  const preco = await created<{ id: string }>(
    nav.post('/sale-prices', { itemKind: 'vaccine', itemId: vacinaId, unitId: null, price: '150.00' }, chave()),
    'preço',
  );
  const banco = await created<{ id: string }>(
    nav.post(
      '/finance/accounts',
      {
        kind: 'bank',
        name: `Conta ${rotulo}`,
        legalEntityId,
        bankCode: '001',
        branch: '1234',
        accountNumber: rotulo === 'A' ? '11111-1' : '22222-2',
      },
      chave(),
    ),
    'conta bancária',
  );
  const cofre = await created<{ id: string }>(
    nav.post('/finance/accounts', { kind: 'safe', name: `Cofre ${rotulo}`, unitId }, chave()),
    'cofre',
  );
  const categoria = await created<{ id: string }>(
    nav.post('/finance/categories', { direction: 'expense', name: `Material ${rotulo}` }, chave()),
    'categoria',
  );
  const adquirente = await created<{ id: string }>(
    nav.post('/finance/acquirers', { name: `Adquirente ${rotulo}`, settlementAccountId: banco.id }, chave()),
    'adquirente',
  );
  const saldo = await created<{ id: string }>(
    nav.post('/finance/openings', { accountId: cofre.id, amount: '10.00' }, chave()),
    'saldo inicial',
  );
  // (Etapa 4b) Empresa e contrato ativo, pela API.
  const empresaNome = `Empresa Cliente ${rotulo} Ltda`;
  const empresaCnpj = rotulo === 'A' ? '91734526000150' : '62841739000183';
  const empresa = await created<{ id: string }>(
    nav.post(
      '/client-companies',
      { cnpj: empresaCnpj, corporateName: empresaNome, contactName: `Contato ${rotulo}` },
      chave(),
    ),
    'empresa cliente',
  );
  const contrato = await created<{ id: string; version: number }>(
    nav.post(
      '/company-contracts',
      {
        companyId: empresa.id,
        unitId,
        startsOn: '2026-01-01',
        paymentTermDays: 30,
        prices: [{ itemKind: 'vaccine', itemId: vacinaId, price: '120.00' }],
      },
      chave(),
    ),
    'contrato',
  );
  // Quem lança não ativa (ADR-0067, item 27).
  const owner = createOwnerClient(1);
  try {
    await activateAsOther(owner, contrato.id);
  } finally {
    await owner.$disconnect();
  }
  // (ADR-0067) Um PDF fictício na importação de contratos.
  const envio = await nav.post(
    '/company-contract-imports/files',
    syntheticPdf({ lines: [`Contrato de convênio fictício da rede ${rotulo}`] }),
    { headers: { 'Content-Type': 'application/pdf', 'X-File-Name': 'contrato.pdf' } },
  );
  if (envio.status !== 200) throw new Error(`importação de contrato: ${envio.status} ${JSON.stringify(envio.body)}`);
  const importado = envio.body as { importId: string; documentId: string };
  const titulos = await created<{ items: { id: string }[] }>(
    nav.post(
      '/finance/titles',
      {
        direction: 'payable',
        unitId,
        counterparty: { kind: 'other', name: `Concessionária ${rotulo}` },
        categoryId: categoria.id,
        description: `Conta de energia ${rotulo}`,
        dueOn: '2026-12-31',
        amount: '50.00',
      },
      chave(),
    ),
    'conta a pagar manual',
  );
  const comBoleto = await created<{ items: { id: string }[] }>(
    nav.post(
      '/finance/titles',
      {
        direction: 'payable',
        unitId,
        counterparty: { kind: 'other', name: `Fornecedor do boleto ${rotulo}` },
        categoryId: categoria.id,
        description: `Compra com boleto ${rotulo}`,
        dueOn: '2026-12-31',
        amount: '80.00',
      },
      chave(),
    ),
    'conta a pagar do boleto',
  );
  const boletos = await vincularBoleto(nav, unitId, comBoleto.items[0]!.id, '80.00', rotulo);
  const receita = await created<{ id: string }>(
    nav.post('/finance/categories', { direction: 'income', name: `Receitas ${rotulo}` }, chave()),
    'categoria de receita',
  );
  const aReceber = await created<{ items: { id: string }[] }>(
    nav.post(
      '/finance/titles',
      {
        direction: 'receivable',
        unitId,
        counterparty: { kind: 'company', companyId: empresa.id },
        categoryId: receita.id,
        description: `Aluguel da sala ${rotulo}`,
        dueOn: '2026-01-02',
        amount: '40.00',
      },
      chave(),
    ),
    'conta a receber manual',
  );
  const baixa = await created<{ id: string; lines: { id: string }[] }>(
    nav.post(
      '/finance/settlement-batches',
      { accountId: banco.id, settledOn: '2026-01-02', lines: [{ titleId: aReceber.items[0]!.id, principal: '40.00' }] },
      chave(),
    ),
    'baixa',
  );
  const transferencia = await created<{ id: string }>(
    nav.post(
      '/finance/transfers',
      { kind: 'transfer', fromAccountId: banco.id, toAccountId: cofre.id, amount: '1.00' },
      chave(),
    ),
    'transferência',
  );
  // (C-13) Caixa, sessão, venda, pagamento, sangria e pedido, pela API.
  const naUnidade = () => ({ headers: { ...chave().headers, 'X-Unit-Id': unitId } });
  const caixa = await created<{ id: string }>(
    nav.post('/finance/accounts', { kind: 'cash_register', name: `Caixa ${rotulo}`, unitId }, chave()),
    'caixa',
  );
  const sessao = await created<{ id: string }>(
    nav.post('/cash/sessions', { unitId, registerId: caixa.id, countedAmount: '0.00' }, naUnidade()),
    'sessão de caixa',
  );
  const rascunho = await created<{ id: string; version: number }>(
    nav.post(
      '/sales',
      {
        unitId,
        payerPersonId: familia.maeId,
        items: [
          {
            itemKind: 'vaccine',
            itemId: vacinaId,
            beneficiaryPersonId: familia.filhoId,
            quantity: 2,
            intent: 'scheduled',
          },
        ],
      },
      naUnidade(),
    ),
    'rascunho de venda',
  );
  const confirmada = await nav.post(`/sales/${rascunho.id}/confirm`, { version: rascunho.version }, naUnidade());
  if (confirmada.status !== 200)
    throw new Error(`confirmação: ${confirmada.status} ${JSON.stringify(confirmada.body)}`);
  const paga = await created<{ version: number; items: { id: string }[]; payments: { id: string }[] }>(
    nav.post(`/sales/${rascunho.id}/payments`, { method: 'cash', amount: '300.00', tendered: '300.00' }, naUnidade()),
    'pagamento',
  );
  const direitos = (await nav.get(`/dose-entitlements?unitId=${unitId}&saleId=${rascunho.id}`, naUnidade())).body as {
    items: { id: string }[];
  };
  const sangria = await created<{ withdrawals: { id: string }[] }>(
    nav.post(`/cash/sessions/${sessao.id}/withdrawals`, { amount: '10.00', note: 'Para o cofre' }, naUnidade()),
    'sangria',
  );
  const estorno = await created<{ reversalRequests: { id: string }[] }>(
    nav.post(
      `/cash/sessions/${sessao.id}/reversal-requests`,
      { target: 'withdrawal', targetId: sangria.withdrawals[0]!.id, reason: `Estorno sintético ${rotulo}` },
      naUnidade(),
    ),
    'pedido de estorno',
  );
  const estornoCaixaId = estorno.reversalRequests[0]!.id;
  const retirado = await nav.post(`/cash/reversal-requests/${estornoCaixaId}/withdraw`, {}, naUnidade());
  if (retirado.status !== 200)
    throw new Error(`retirada do estorno: ${retirado.status} ${JSON.stringify(retirado.body)}`);
  const pedido = await created<{ id: string }>(
    nav.post(
      `/sales/${rascunho.id}/requests`,
      {
        kind: 'cancellation',
        version: paga.version,
        items: [{ itemId: paga.items[0]!.id, quantity: 1 }],
        refundPlan: [{ paymentId: paga.payments[0]!.id, method: 'cash', amount: '150.00' }],
        reason: `Cancelamento ${rotulo}`,
      },
      naUnidade(),
    ),
    'pedido de cancelamento',
  );
  return {
    servicoId: servico.id,
    servicoNome,
    precoId: preco.id,
    contaBancoId: banco.id,
    cofreId: cofre.id,
    categoriaId: categoria.id,
    adquirenteId: adquirente.id,
    saldoInicialId: saldo.id,
    caixaId: caixa.id,
    sessaoId: sessao.id,
    vendaId: rascunho.id,
    itemId: paga.items[0]!.id,
    direitoId: direitos.items[0]!.id,
    pagamentoId: paga.payments[0]!.id,
    sangriaId: sangria.withdrawals[0]!.id,
    estornoCaixaId,
    pedidoId: pedido.id,
    devolucaoId: '',
    empresaId: empresa.id,
    empresaNome,
    empresaCnpj,
    contratoId: contrato.id,
    importacaoContratoId: importado.importId,
    documentoContratoId: importado.documentId,
    aditivoContratoId: '',
    tituloId: titulos.items[0]!.id,
    ...boletos,
    arquivoDaContaId: (
      await created<{ id: string }>(
        nav.post(`/finance/titles/${titulos.items[0]!.id}/attachments`, syntheticPdf({ lines: [`Conta ${rotulo}`] }), {
          headers: { 'Content-Type': 'application/pdf', 'X-File-Name': 'conta.pdf', ...chave().headers },
        }),
        'arquivo da conta',
      )
    ).id,
    despesaFixaId: (
      await created<{ id: string }>(
        nav.post(
          '/finance/recurring-payables',
          {
            unitId,
            counterparty: { kind: 'other', name: `Imobiliária ${rotulo}` },
            categoryId: categoria.id,
            description: `Aluguel da unidade ${rotulo}`,
            amount: '1000.00',
            firstDueOn: '2026-12-10',
          },
          chave(),
        ),
        'despesa fixa',
      )
    ).id,
    baixaId: baixa.id,
    linhaBaixaId: baixa.lines[0]!.id,
    transferenciaId: transferencia.id,
  };
}

/**
 * Devolução pendente da venda semeada, gravada direto no banco (a aprovação do cancelamento exigiria
 * outra pessoa com `sales.approve`, que a rede B não tem): alvo das provas das rotas de devolução.
 */
export async function semearDevolucao(owner: PrismaClient, tenantId: string, c: Comercial): Promise<Comercial> {
  const [row] = await inTenant(
    owner,
    tenantId,
    (tx) =>
      tx.$queryRaw<{ id: string }[]>`
      INSERT INTO sale_refunds (tenant_id, sale_id, unit_id, payment_id, request_id, method, amount, created_by)
      SELECT s.tenant_id, s.id, s.unit_id, ${c.pagamentoId}::uuid, ${c.pedidoId}::uuid, 'cash', 150.00, s.created_by
        FROM sales s WHERE s.id = ${c.vendaId}::uuid
      RETURNING id::text`,
  );
  return { ...c, devolucaoId: row!.id };
}

export async function semearAditivo(
  owner: PrismaClient,
  tenantId: string,
  createdBy: string,
  c: Comercial,
): Promise<Comercial> {
  const { id } = await inTenant(owner, tenantId, (tx) =>
    tx.companyContractAmendment.create({
      data: {
        tenantId,
        contractId: c.contratoId,
        sequence: 1,
        effectiveOn: new Date('2027-01-01'),
        changes: { terms: [], prices: [], keptPrices: 0 },
        createdBy,
      },
    }),
  );
  return { ...c, aditivoContratoId: id };
}

/** Ids da configuração comercial (para conferir que nenhuma resposta do outro tenant os traz). */
export const idsComerciais = (c: Comercial): string[] => [
  c.servicoId,
  c.precoId,
  c.contaBancoId,
  c.cofreId,
  c.categoriaId,
  c.adquirenteId,
  c.saldoInicialId,
  c.caixaId,
  c.sessaoId,
  c.vendaId,
  c.itemId,
  c.direitoId,
  c.pagamentoId,
  c.sangriaId,
  c.estornoCaixaId,
  c.pedidoId,
  c.devolucaoId,
  c.empresaId,
  c.contratoId,
  c.importacaoContratoId,
  c.documentoContratoId,
  c.aditivoContratoId,
  c.tituloId,
  c.conferenciaId,
  c.arquivoDaConferenciaId,
  c.boletoId,
  c.mudancaId,
  c.despesaFixaId,
  c.baixaId,
  c.linhaBaixaId,
  c.transferenciaId,
];
