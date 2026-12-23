"use client";
import Link from "next/link";
import { useState } from "react";
import { PageHeader } from "@/components/ds/page-header";
import { EmptyState } from "@/components/ds/empty-state";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { useSession } from "@/lib/session/session-provider";
import { Button } from "@/components/ui/button";
import { FinanceSwitch } from "../workspace/frame";
import { useFinanceView } from "../workspace/rollout";
import { IntercompanyWorkspace } from "../workspace/intercompany";
import { Preview } from "./preview";
import { Entries } from "./entries";
import { Closings } from "./closings";
import { linkClass } from "./shared";

export function IntercompanyPage() {
  return <FinanceSwitch next={<IntercompanyWorkspace />} classic={<ClassicIntercompany />} />;
}
function ClassicIntercompany() {
  const session = useSession();
  const view = useFinanceView();
  return (
    <div className="min-w-0 space-y-6">
      <PageHeader
        title="Acerto entre CNPJs"
        description="Repasses, extrato e fechamento mensal da rede"
        actions={
          view.available ? (
            <Button variant="outline" onClick={view.toggle}>
              Voltar à tela nova
            </Button>
          ) : undefined
        }
      />
      {session.networkPermissions.includes("finance.read") ? (
        <Workspace
          key={`${session.tenant.id}:${session.user.id}:${session.activeUnitId}:${session.networkPermissions.join()}`}
        />
      ) : (
        <EmptyState
          title="Esta área é do Financeiro de rede."
          description="É necessária a permissão de leitura financeira de rede."
        />
      )}
    </div>
  );
}
function Workspace() {
  const [tab, setTab] = useState("preview");
  return (
    <>
      <Link href="/financeiro" className={linkClass}>
        Voltar ao financeiro
      </Link>
      <Tabs value={tab} onValueChange={setTab} className="gap-6">
        <TabsList aria-label="Acerto entre CNPJs" className="h-auto! w-full flex-wrap justify-start gap-1 p-1 sm:w-fit">
          <TabsTrigger value="preview" className="min-h-11 px-3 motion-reduce:transition-none">
            Prévia do mês
          </TabsTrigger>
          <TabsTrigger value="entries" className="min-h-11 px-3 motion-reduce:transition-none">
            Extrato
          </TabsTrigger>
          <TabsTrigger value="closings" className="min-h-11 px-3 motion-reduce:transition-none">
            Fechamentos
          </TabsTrigger>
        </TabsList>
        <TabsContent value="preview">
          <Preview />
        </TabsContent>
        <TabsContent value="entries">
          <Entries />
        </TabsContent>
        <TabsContent value="closings">
          <Closings />
        </TabsContent>
      </Tabs>
    </>
  );
}
