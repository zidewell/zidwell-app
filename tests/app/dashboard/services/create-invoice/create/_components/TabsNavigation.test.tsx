// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import TabsNavigation from "@/app/dashboard/services/create-invoice/create/_components/TabsNavigation";

function setup(activeTab: "create" | "preview" = "create") {
  const onTabChange = vi.fn();
  render(
    <TabsNavigation
      activeTab={activeTab}
      onTabChange={onTabChange}
      createContent={<p>Create form</p>}
      previewContent={<p>Invoice preview</p>}
    />,
  );
  return { onTabChange };
}

describe("TabsNavigation", () => {
  it("renders both tabs", () => {
    setup();

    expect(screen.getByRole("tab", { name: /create invoice/i })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /preview invoice/i })).toBeInTheDocument();
  });

  it("shows the create content on the create tab", () => {
    setup("create");

    expect(screen.getByText("Create form")).toBeInTheDocument();
    expect(screen.queryByText("Invoice preview")).not.toBeInTheDocument();
  });

  it("shows the preview content on the preview tab", () => {
    setup("preview");

    expect(screen.getByText("Invoice preview")).toBeInTheDocument();
    expect(screen.queryByText("Create form")).not.toBeInTheDocument();
  });

  it("notifies the parent when the preview tab is clicked", async () => {
    const user = userEvent.setup();
    const { onTabChange } = setup("create");

    await user.click(screen.getByRole("tab", { name: /preview invoice/i }));

    expect(onTabChange).toHaveBeenCalledWith("preview");
  });

  it("notifies the parent when switching back to create", async () => {
    const user = userEvent.setup();
    const { onTabChange } = setup("preview");

    await user.click(screen.getByRole("tab", { name: /create invoice/i }));

    expect(onTabChange).toHaveBeenCalledWith("create");
  });

  it("marks the active tab as selected", () => {
    setup("preview");

    expect(screen.getByRole("tab", { name: /preview invoice/i })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByRole("tab", { name: /create invoice/i })).toHaveAttribute(
      "aria-selected",
      "false",
    );
  });
});
