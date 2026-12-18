// ARQUIVO SENSÍVEL (integração/segurança): toda mudança pede revisão de segurança (CLAUDE.md, seção 2).
//
// O navegador fala só com a origem do web; este route handler repassa /api/* à API interna
// (API_INTERNAL_URL) com o IP confiável do cliente e só os cookies da API. Detalhes em
// src/lib/api/proxy-route.ts.
import type { NextRequest } from "next/server";
import { forwardToApi } from "@/lib/api/proxy-route";

const handler = (request: NextRequest) => forwardToApi(request);

export const GET = handler;
export const HEAD = handler;
export const POST = handler;
export const PUT = handler;
export const PATCH = handler;
export const DELETE = handler;
