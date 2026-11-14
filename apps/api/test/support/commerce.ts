import type { TestBrowser } from './auth-app.js';
import { chave } from './patients.js';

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
}

async function created<T>(promise: Promise<{ status: number; body: unknown }>, what: string): Promise<T> {
  const res = await promise;
  if (res.status !== 201) throw new Error(`${what}: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body as T;
}

export async function semearComercial(
  nav: TestBrowser,
  rotulo: 'A' | 'B',
  unitId: string,
  legalEntityId: string,
  vacinaId: string,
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
  return {
    servicoId: servico.id,
    servicoNome,
    precoId: preco.id,
    contaBancoId: banco.id,
    cofreId: cofre.id,
    categoriaId: categoria.id,
    adquirenteId: adquirente.id,
    saldoInicialId: saldo.id,
  };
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
];
