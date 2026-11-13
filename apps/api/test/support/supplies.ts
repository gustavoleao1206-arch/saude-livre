import type { TestBrowser } from './auth-app.js';
import { chave } from './patients.js';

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

export async function semearSuprimentos(nav: TestBrowser, rotulo: 'A' | 'B', unitId: string): Promise<Suprimentos> {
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
    nav.post(
      '/suppliers',
      { cnpj: fornecedorCnpj, corporateName: fornecedorNome, licenseValidUntil: '2099-12-31' },
      chave(),
    ),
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
  return {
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
