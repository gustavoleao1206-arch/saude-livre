import { nfeAccessKeyCheckDigit } from '@sl/contracts';
import type { TestBrowser } from './auth-app.js';
import { chave } from './patients.js';
import { formularioDaConferencia } from './receipt-drafts.js';

/** (M03/M04) Vacina, apresentação e fornecedor de uma rede, criados pela API (alvos do isolamento). */
export interface Suprimentos {
  readonly vacinaId: string;
  readonly vacinaNome: string;
  readonly apresentacaoId: string;
  readonly apresentacaoNome: string;
  readonly gtin: string;
  readonly fornecedorId: string;
  readonly fornecedorNome: string;
  readonly fornecedorCnpj: string;
  /** Pedido de compra em rascunho na unidade informada. */
  readonly pedidoId: string;
  /** (C-10) Estoque na unidade: recebimento com um lote, perda pendente (pedido + bloqueio), recolhimento,
   * inventário aberto, equipamento com uma leitura. */
  readonly recebimentoId: string;
  readonly loteId: string;
  readonly pedidoEstoqueId: string;
  readonly bloqueioId: string;
  readonly recolhimentoId: string;
  readonly inventarioId: string;
  readonly equipamentoId: string;
  readonly leituraId: string;
  /** (M10a) Pedido de transferência da `outraUnidadeId` para a unidade (sem mover estoque); nulo sem ela. */
  readonly transferenciaId: string | null;
  /** (ADR-0045 etapa 2) O código do produto no fornecedor que o recebimento ensinou (nulo sem `stock.catalog.manage`). */
  readonly codigoFornecedorId: string | null;
  /** (ADR-0061) Uma nota em conferência na unidade, sem entrada no estoque. */
  readonly conferenciaId: string;
}

/** GTIN-13 válido a partir de 12 dígitos (dígito verificador módulo 10). */
export function gtinValido(base12: string): string {
  const digits = base12.split('').map(Number);
  const sum = [...digits].reverse().reduce((acc, d, i) => acc + d * (i % 2 === 0 ? 3 : 1), 0);
  return `${base12}${(10 - (sum % 10)) % 10}`;
}

async function created<T>(promise: Promise<{ status: number; body: unknown }>, what: string): Promise<T> {
  const res = await promise;
  if (res.status !== 201) throw new Error(`${what}: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body as T;
}

export async function semearSuprimentos(
  nav: TestBrowser,
  rotulo: 'A' | 'B',
  unitId: string,
  agora: Date,
  outraUnidadeId?: string,
): Promise<Suprimentos> {
  const vacinaNome = `Vacina Isolamento ${rotulo}`;
  const vacina = await created<{ id: string }>(
    nav.post('/vaccines', { name: vacinaNome, route: 'intramuscular' }, chave()),
    'vacina',
  );
  const apresentacaoNome = `Produto Isolamento ${rotulo}`;
  const gtin = gtinValido(rotulo === 'A' ? '789100031550' : '789100031551');
  const apresentacao = await created<{ id: string }>(
    nav.post(
      '/vaccine-products',
      {
        vaccineId: vacina.id,
        manufacturer: `Fabricante ${rotulo}`,
        tradeName: apresentacaoNome,
        anvisaRegistration: rotulo === 'A' ? '1234567890123' : '9876543210987',
        gtin,
        dosesPerVial: 1,
        vialsPerPack: 10,
      },
      chave(),
    ),
    'apresentação',
  );
  const fornecedorNome = `Distribuidora Isolamento ${rotulo} Ltda`;
  const fornecedorCnpj = rotulo === 'A' ? '11444777000161' : '45723174000110';
  const fornecedor = await created<{ id: string }>(
    nav.post('/suppliers', { cnpj: fornecedorCnpj, corporateName: fornecedorNome }, chave()),
    'fornecedor',
  );
  const pedido = await created<{ id: string }>(
    nav.post(
      '/purchase-orders',
      { unitId, supplierId: fornecedor.id, items: [{ productId: apresentacao.id, packs: 1, packPrice: '10.00' }] },
      chave(),
    ),
    'pedido de compra',
  );
  // Estoque (C-10): recebimento sem pedido de 20 doses num lote.
  const me = (await nav.get('/me')).body as { units: { id: string; legalEntityCnpj: string }[] };
  const recipient = me.units.find((u) => u.id === unitId)!.legalEntityCnpj;
  const first43 = `272611${fornecedorCnpj}55001${String(rotulo === 'A' ? 901 : 902).padStart(9, '0')}112345678`;
  const day = (n: number) => new Date(agora.getTime() + n * 86_400_000).toISOString().slice(0, 10);
  const recebimento = await created<{ id: string; items: { lots: { lot: { id: string } }[] }[] }>(
    nav.post(
      '/stock/receipts',
      {
        unitId,
        supplierId: fornecedor.id,
        invoice: {
          accessKey: first43 + String(nfeAccessKeyCheckDigit(first43)),
          number: rotulo === 'A' ? 901 : 902,
          series: 1,
          issuedOn: day(-1),
          issuerCnpj: fornecedorCnpj,
          recipientCnpj: recipient,
          total: '20.00',
        },
        arrivalTemperatureC: 5,
        withoutOrderReason: 'Semente do isolamento',
        items: [
          {
            productId: apresentacao.id,
            // ADR-0045 etapa 2: o código do produto no fornecedor (o recebimento ensina o vínculo).
            supplierCode: `COD-${rotulo}`,
            commercialUnit: 'dose',
            quantity: 20,
            costs: { product: '20.00' },
            lots: [{ lotNumber: `L${rotulo}1`, expiresOn: day(365), doses: 20 }],
          },
        ],
      },
      chave(),
    ),
    'recebimento',
  );
  const loteId = recebimento.items[0]!.lots[0]!.lot.id;
  const codigos = await nav.get(`/stock/supplier-codes?supplierId=${fornecedor.id}`);
  const codigoFornecedorId =
    codigos.status === 200 ? ((codigos.body as { items: { id: string }[] }).items[0]?.id ?? null) : null;
  const perda = await created<{ request: { id: string; lines: { blockId: string }[] } }>(
    nav.post('/stock/losses', { unitId, lotId: loteId, doses: 11, reason: 'broken' }, chave()),
    'perda pendente',
  );
  const recolhimento = await created<{ id: string }>(
    nav.post(
      '/stock/recalls',
      { vaccineId: vacina.id, lotNumber: `RC${rotulo}9`, reason: 'Recolhimento do isolamento' },
      chave(),
    ),
    'recolhimento',
  );
  const inventario = await created<{ id: string }>(nav.post('/stock/inventories', { unitId }, chave()), 'inventário');
  const equipamento = await created<{ id: string }>(
    nav.post('/cold-equipments', { unitId, name: `Câmara ${rotulo}`, kind: 'refrigerator' }, chave()),
    'equipamento',
  );
  const leitura = await created<{ id: string }>(
    nav.post(
      `/cold-equipments/${equipamento.id}/readings`,
      { currentC: 5, measuredAt: new Date(agora.getTime() - 60_000).toISOString() },
      chave(),
    ),
    'leitura',
  );
  const conferencia = await created<{ id: string }>(
    nav.post(
      '/stock/receipt-drafts',
      { unitId, source: null, fromXml: false, pendingCount: 1, form: formularioDaConferencia() },
      chave(),
    ),
    'conferência da nota',
  );
  // M10a: um pedido de transferência (a unidade pede à outra), alvo das provas de acesso cruzado.
  const transferencia = outraUnidadeId
    ? await created<{ id: string }>(
        nav.post(
          '/stock/transfers/requests',
          { fromUnitId: outraUnidadeId, toUnitId: unitId, items: [{ productId: apresentacao.id, doses: 1 }] },
          chave(),
        ),
        'pedido de transferência',
      )
    : null;
  return {
    transferenciaId: transferencia?.id ?? null,
    codigoFornecedorId,
    conferenciaId: conferencia.id,
    recebimentoId: recebimento.id,
    loteId,
    pedidoEstoqueId: perda.request.id,
    bloqueioId: perda.request.lines[0]!.blockId,
    recolhimentoId: recolhimento.id,
    inventarioId: inventario.id,
    equipamentoId: equipamento.id,
    leituraId: leitura.id,
    pedidoId: pedido.id,
    vacinaId: vacina.id,
    vacinaNome,
    apresentacaoId: apresentacao.id,
    apresentacaoNome,
    gtin,
    fornecedorId: fornecedor.id,
    fornecedorNome,
    fornecedorCnpj,
  };
}
