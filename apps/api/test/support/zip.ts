import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Leitores de ZIP independentes do gerador (ADR-0027 §2): o `unzip -t` (Info-ZIP) e o `zipfile` do Python, que
 * conferem o CRC de cada arquivo. O ZIP vai para uma pasta temporária própria e é apagado no fim; o script do Python
 * fica fora dela e roda isolado (`-I`), sem ler nada da pasta do arquivo.
 */

export interface ZipEntryRead {
  readonly name: string;
  /** 0 = store, 8 = deflate. */
  readonly method: number;
  readonly size: number;
  /** `[ano, mês, dia, hora, minuto, segundo]` gravados no ZIP. */
  readonly dateTime: readonly number[];
  readonly utf8Flag: boolean;
  readonly content: Buffer;
}

const PYTHON_READER = `
import base64, json, sys, zipfile
with zipfile.ZipFile(sys.argv[1]) as z:
    bad = z.testzip()
    out = {"bad": bad, "entries": []}
    for info in z.infolist():
        out["entries"].append({
            "name": info.filename,
            "method": info.compress_type,
            "size": info.file_size,
            "dateTime": list(info.date_time),
            "utf8Flag": bool(info.flag_bits & 0x800),
            "content": base64.b64encode(z.read(info.filename)).decode("ascii"),
        })
print(json.dumps(out))
`;

const withTempFile = <T>(zip: Buffer, fn: (path: string) => T): T => {
  const dir = mkdtempSync(join(tmpdir(), 'sl-zip-'));
  const path = join(dir, 'pacote.zip');
  try {
    writeFileSync(path, zip);
    return fn(path);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

/** `unzip -t`: a saída do teste de integridade (falha lança erro). */
export const unzipTest = (zip: Buffer): string =>
  withTempFile(zip, (path) => execFileSync('unzip', ['-t', path], { encoding: 'utf8' }));

/** Lê o ZIP com o `zipfile` do Python: os arquivos, na ordem, com o conteúdo. Lança erro se algum CRC não bater. */
export const readZip = (zip: Buffer): ZipEntryRead[] =>
  withTempFile(zip, (path) => {
    const raw = execFileSync('python3', ['-I', '-c', PYTHON_READER, path], { encoding: 'utf8' });
    const parsed = JSON.parse(raw) as {
      bad: string | null;
      entries: (Omit<ZipEntryRead, 'content'> & { content: string })[];
    };
    if (parsed.bad !== null) throw new Error(`CRC inválido no ZIP: ${parsed.bad}`);
    return parsed.entries.map((entry) => ({ ...entry, content: Buffer.from(entry.content, 'base64') }));
  });
