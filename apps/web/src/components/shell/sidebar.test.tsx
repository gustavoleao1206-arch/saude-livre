import { beforeAll, expect, it, vi } from "vitest";
import { render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Sidebar, SidebarMenuButton, SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { installBrowserMocks } from "../../../tests/browser-mocks";

vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => true }));
beforeAll(installBrowserMocks);

it("drawer ignora item indisponível no foco inicial e fecha com um Escape, devolvendo o foco", async () => {
  const user = userEvent.setup();
  render(
    <TooltipProvider>
      <SidebarProvider defaultOpen={false}>
        <Sidebar>
          <SidebarMenuButton aria-disabled="true" tooltip="Pacotes · Em breve">
            Pacotes
          </SidebarMenuButton>
          <SidebarMenuButton asChild tooltip="Dashboard">
            <a href="/dashboard">Dashboard</a>
          </SidebarMenuButton>
        </Sidebar>
        <SidebarTrigger />
      </SidebarProvider>
    </TooltipProvider>,
  );
  const trigger = screen.getByRole("button", { name: "Alternar menu lateral" });
  await user.click(trigger);
  const dialog = await screen.findByRole("dialog", { name: "Navegação principal" });
  expect(within(dialog).getByRole("link", { name: "Dashboard" })).toHaveFocus();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(trigger).toHaveFocus();
});
