import { ProblemError } from "@/lib/api/problem";
import { z } from "zod";
/** Preserve contract validation paths after converting Brazilian form inputs. */
export function contractInput<S extends z.ZodType>(schema: S) {
  return (value: unknown, ctx: z.RefinementCtx): z.output<S> => {
    const parsed = schema.safeParse(value);
    if (parsed.success) return parsed.data;
    for (const issue of parsed.error.issues) ctx.addIssue({ code: "custom", path: issue.path, message: issue.message });
    return z.NEVER;
  };
}

/** The API identifies the discount object; the editable control is its value. */
export async function withSaleFieldErrors<T>(operation: Promise<T>): Promise<T> {
  try {
    return await operation;
  } catch (error) {
    if (error instanceof ProblemError && error.problem.errors)
      throw new ProblemError({
        ...error.problem,
        errors: error.problem.errors.map((e) => ({
          ...e,
          path:
            error.code.startsWith("package.") && /^items\.\d+$/.test(e.path)
              ? `${e.path}.itemId`
              : /^(items\.\d+\.discount|saleDiscount)$/.test(e.path)
                ? `${e.path}.value`
                : e.path,
        })),
      });
    throw error;
  }
}
