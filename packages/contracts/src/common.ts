import { z } from 'zod';
import './locale.js';

/*
 * Convenções do pacote (0.2.0):
 * - transforms (`.transform`, `z.preprocess`) só em esquemas de REQUEST; respostas usam
 *   validações simples (regex, enum), para `z.toJSONSchema(..., { io: 'output' })` funcionar;
 * - normalizações de entrada usam `.trim()`/`.toUpperCase()`/`.overwrite()` (representáveis no
 *   JSON Schema) e o `pattern` publicado descreve o texto ACEITO na entrada;
 * - esquemas de resposta e de corpo têm `.meta({ id })`; esquemas de QUERY não têm (o
 *   @nestjs/swagger só expande parâmetros de um objeto inline — com `$ref` sairia `parameters: []`).
 */

export const UuidSchema = z.uuid();
export const IsoDateTimeSchema = z.iso.datetime();

/**
 * Caracteres proibidos em texto de uma linha:
 * C0 (U+0000–U+001F), DEL e C1 (U+007F–U+009F), hífen suave (U+00AD), largura zero e marcas de
 * direção (U+200B–U+200F), separadores de linha/parágrafo (U+2028–U+2029), controles bidi
 * (U+202A–U+202E, U+2066–U+2069), invisíveis de formatação (U+2060–U+2064) e BOM (U+FEFF).
 * Evita nomes "vazios" ou visualmente falsificados na auditoria e nas listas.
 */
const FORBIDDEN_SINGLE_LINE =
  // eslint-disable-next-line no-control-regex -- intencional: rejeitar caracteres de controle
  /[\u0000-\u001F\u007F-\u009F\u00AD\u200B-\u200F\u2028-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/;
/** Igual ao anterior, mas permite quebra de linha (\n) e tabulação (\t). */
const FORBIDDEN_MULTILINE =
  // eslint-disable-next-line no-control-regex -- intencional: rejeitar caracteres de controle
  /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u00AD\u200B-\u200F\u2028-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/;
const FORBIDDEN_ANYWHERE = new RegExp(FORBIDDEN_MULTILINE.source, 'g');
const HAS_LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

export const INVALID_TEXT_MESSAGE = 'Texto contém caracteres inválidos';
const NEEDS_LETTER_MESSAGE = 'Informe um texto com letras ou números';
/** O texto não tem caractere de controle, invisível ou que inverte a direção da leitura. */
export const isCleanLine = (value: string): boolean => !FORBIDDEN_SINGLE_LINE.test(value);

/**
 * Texto guardado pela metade (rascunho): em vez de recusar, tira o que um campo de texto não deve ter. O Postgres não
 * aceita U+0000, e um caractere invisível colado numa caixa não pode impedir de salvar.
 */
export const draftText = (max: number) =>
  z
    .string()
    .overwrite((v) => v.replace(FORBIDDEN_ANYWHERE, ''))
    .max(max, `Use no máximo ${String(max)} caracteres`);

const minMessage = (min: number) => (min <= 1 ? 'Campo obrigatório' : `Informe ao menos ${min} caracteres`);

/**
 * Entrada de texto de uma linha (esquemas de REQUEST): remove espaços nas pontas, normaliza
 * para NFC, rejeita caracteres de controle/invisíveis/bidi e exige ao menos uma letra ou número.
 */
export const cleanText = (min: number, max: number) =>
  z
    .string()
    .trim()
    .normalize('NFC')
    .min(min, { message: minMessage(min), abort: true })
    .max(max, { message: `Use no máximo ${max} caracteres`, abort: true })
    .refine((v) => !FORBIDDEN_SINGLE_LINE.test(v), { message: INVALID_TEXT_MESSAGE, abort: true })
    .refine((v) => HAS_LETTER_OR_DIGIT.test(v), NEEDS_LETTER_MESSAGE);

/**
 * Texto de várias linhas (descrições em textarea): como `cleanText`, mas aceita `\n` e `\t`.
 * `\r\n` e `\r` são convertidos para `\n` antes da validação.
 */
export const cleanMultilineText = (min: number, max: number) =>
  z
    .string()
    .overwrite((v) => v.replace(/\r\n?/g, '\n'))
    .trim()
    .normalize('NFC')
    .min(min, { message: minMessage(min), abort: true })
    .max(max, { message: `Use no máximo ${max} caracteres`, abort: true })
    .refine((v) => !FORBIDDEN_MULTILINE.test(v), { message: INVALID_TEXT_MESSAGE, abort: true })
    .refine((v) => HAS_LETTER_OR_DIGIT.test(v), NEEDS_LETTER_MESSAGE);

/**
 * Texto livre de filtros (`q`) e identificadores textuais em query string: rejeita NUL e
 * demais caracteres de controle/invisíveis (o Postgres recusa 0x00 e a API responderia 500).
 * `%` e `_` são aceitos — o backend escapa os curingas do ILIKE.
 */
export const searchText = (max: number) =>
  z
    .string()
    .trim()
    .normalize('NFC')
    .max(max, { message: `Use no máximo ${max} caracteres`, abort: true })
    .refine((v) => !FORBIDDEN_SINGLE_LINE.test(v), INVALID_TEXT_MESSAGE);

/** Campo opcional de formulário: string vazia (ou só espaços) vira `null`. */
export const blankToNull = (value: string | null): string | null =>
  typeof value === 'string' && value.trim() === '' ? null : value;

/**
 * `schema.nullable()` que aceita '' (input em branco do formulário) como `null`.
 * Só em esquemas de REQUEST.
 */
export const nullableFormField = <T extends z.ZodType<string, string>>(schema: T) =>
  z.preprocess(blankToNull, schema.nullable());

/**
 * E-mail normalizado (minúsculas, sem espaços nas pontas). O `format: email` vai na meta para
 * o OpenAPI de ENTRADA refletir a validação real (o modo input só mostra o lado de entrada do pipe).
 */
export const EmailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(254, 'Use no máximo 254 caracteres')
  .pipe(z.email({ error: 'E-mail inválido' }))
  .meta({ format: 'email' });

export const ActiveStatusSchema = z.enum(['active', 'inactive'], { error: 'Selecione a situação' });
export type ActiveStatus = z.infer<typeof ActiveStatusSchema>;

/**
 * Cursor opaco (base64url gerado pela API). Nas listas por nome, o cursor leva a posição
 * `(nome, id)` cifrada: com nomes de até 200 caracteres acentuados passa de 512 caracteres.
 */
export const CursorSchema = z
  .string()
  .max(2048, { message: 'Cursor inválido', abort: true })
  .regex(/^[A-Za-z0-9_-]+$/, 'Cursor inválido');

/**
 * `limit` chega como texto na query string e é convertido; o tipo de ENTRADA é `number`
 * (o web monta a query com número e o TypeScript recusa texto ou objeto).
 */
export const limitSchema = (defaultValue: number, max: number) =>
  z.coerce.number<number>().int().min(1).max(max).default(defaultValue);

export const CursorQuerySchema = z.object({
  cursor: CursorSchema.optional(),
  limit: limitSchema(25, 100),
});
/** Tipo de entrada (web/mocks): `{ cursor?: string; limit?: number }`. */
export type CursorQuery = z.input<typeof CursorQuerySchema>;
/** Tipo já validado (controller da API): `limit` sempre presente. */
export type CursorQueryParsed = z.output<typeof CursorQuerySchema>;

export const pageOf = <T extends z.ZodType>(item: T) =>
  z.object({
    items: z.array(item),
    nextCursor: z.string().nullable(),
  });

/** `{ items: T[] }` sem paginação (listas curtas: catálogos, selects, sessões). */
export const listOf = <T extends z.ZodType>(item: T) => z.object({ items: z.array(item) });

/** Rejeita valores repetidos num array (ex.: permissões). */
export const hasNoDuplicates = (items: readonly unknown[]): boolean => new Set(items).size === items.length;

/**
 * Texto numérico de ENTRADA que pode vir com máscara (GTIN, registro ANVISA): remove espaços,
 * pontos, hífens e barras e exige só dígitos.
 */
export const onlyDigitsText = (max: number, message: string) =>
  z
    .string({ error: message })
    .max(max, { message, abort: true })
    .overwrite((v) => v.replace(/[\s./-]/g, ''))
    .regex(/^\d+$/, { message, abort: true });

/** Número com no máximo 1 casa decimal (temperaturas em °C). */
export const hasOneDecimal = (value: number): boolean => Math.abs(value * 10 - Math.round(value * 10)) < 1e-9;

/**
 * Booleano em query string (`?x=true`). Fica como texto também na saída (transform não cabe no
 * OpenAPI de resposta): a API compara com `'true'`.
 */
export const booleanQuery = () => z.enum(['true', 'false'], { error: 'Use true ou false' });

/** Quem fez e quando (respostas). `userId` nulo = sistema. */
export const PersonStampSchema = z.object({ at: IsoDateTimeSchema, userId: UuidSchema.nullable(), name: z.string() });
export type PersonStamp = z.infer<typeof PersonStampSchema>;
/** Quem fez, quando e por quê (rejeição, cancelamento, estorno). */
export const ReasonStampSchema = PersonStampSchema.extend({ reason: z.string() });
export type ReasonStamp = z.infer<typeof ReasonStampSchema>;

/** Trava otimista nas alterações (`resource.version_conflict`). */
export const VersionSchema = z.number({ error: 'Versão inválida' }).int().min(1);
