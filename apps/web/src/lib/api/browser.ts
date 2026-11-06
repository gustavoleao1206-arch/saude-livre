// ARQUIVO SOB RESPONSABILIDADE DO CLAUDE (integração). O Codex pode IMPORTAR, não editar.
//
// Cliente tipado da API para Client Components. Usa a MESMA origem do frontend
// (/api/* é repassado pelo Next à API), então cookies de sessão seguem first-party.
import type { paths } from "@sl/contracts/openapi";
import createClient from "openapi-fetch";

export const browserApi = createClient<paths>({ baseUrl: "", credentials: "same-origin" });
