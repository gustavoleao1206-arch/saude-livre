import { Button } from "@/components/ui/button";

export function CalendarLoadStatus({
  loading,
  error,
  reload,
}: {
  loading: boolean;
  error?: unknown;
  reload: () => void;
}) {
  return (
    <>
      {loading && <p role="status">Carregando…</p>}
      {!!error && (
        <div role="alert" className="space-y-2">
          <p>Não foi possível carregar os dados.</p>
          <Button variant="outline" onClick={reload}>
            Tentar de novo
          </Button>
        </div>
      )}
    </>
  );
}
