import { problemCodeInfo } from "@sl/contracts";
import { ProblemError, problemMessage } from "@/lib/api/problem";

export function importErrorMessage(error: unknown): string {
  if (!(error instanceof ProblemError)) return problemMessage(error);
  const catalog = problemCodeInfo(error.code).message;
  const detail = error.problem.detail;
  const size =
    error.code === "validation_failed" && error.status === 413
      ? "A planilha pode ter até 5 MB. Divida o arquivo e envie em partes."
      : "";
  return [catalog, detail !== catalog ? detail : null, size].filter(Boolean).join(" ");
}
