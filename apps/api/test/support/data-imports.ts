import { DATA_IMPORT_XLSX_TYPE } from '@sl/contracts';
import { cnpjFrom } from './admin.js';
import { buildXlsx } from './xlsx.js';

/**
 * (Suíte de isolamento, ADR-0033) Uma importação de fornecedores com a prévia pronta, pela API: o administrador sobe
 * uma planilha SINTÉTICA e a conferência termina. A importação só vive na memória da API (nada no banco), e o outro
 * lado tenta ler, cadastrar e cancelar pelo id.
 */
export async function semearImportacao(
  admin: {
    post(
      path: string,
      body?: object,
      options?: { headers?: Record<string, string> },
    ): Promise<{ status: number; body: unknown }>;
    get(path: string): Promise<{ status: number; body: unknown }>;
  },
  rotulo: string,
): Promise<string> {
  const xlsx = buildXlsx([
    ['CNPJ', 'Razão social'],
    [
      cnpjFrom(`99${String(rotulo.charCodeAt(0)).padStart(3, '0')}0000001`.slice(0, 12)),
      `Fornecedor Fictício ${rotulo}`,
    ],
  ]);
  const res = await admin.post('/imports/suppliers', xlsx, { headers: { 'Content-Type': DATA_IMPORT_XLSX_TYPE } });
  if (res.status !== 202) throw new Error(`envio da planilha: ${res.status} ${JSON.stringify(res.body)}`);
  const id = (res.body as { id: string }).id;
  for (let i = 0; i < 500; i++) {
    const current = await admin.get(`/imports/${id}`);
    const status = (current.body as { status?: string }).status;
    if (status === 'ready') return id;
    if (status !== 'checking')
      throw new Error(`conferência da planilha: ${current.status} ${JSON.stringify(current.body)}`);
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error('a conferência da planilha não terminou');
}
