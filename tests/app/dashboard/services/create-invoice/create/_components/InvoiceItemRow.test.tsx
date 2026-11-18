// @vitest-environment jsdom
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import InvoiceItemRow from "@/app/dashboard/services/create-invoice/create/_components/InvoiceItemRow";
import type { InvoiceItem } from "@/app/components/Invoice-components/types";

const item: InvoiceItem = {
  id: "item-1",
  description: "Website design",
  quantity: 3,
  unitPrice: 25_000,
  total: 75_000,
};

function setup(overrides: Partial<InvoiceItem> = {}) {
  const onEdit = vi.fn();
  const onRemove = vi.fn();
  render(<InvoiceItemRow item={{ ...item, ...overrides }} onEdit={onEdit} onRemove={onRemove} />);
  return { onEdit, onRemove };
}

describe("InvoiceItemRow", () => {
  it("renders the description, quantity and amounts", () => {
    setup();

    expect(screen.getByText("Website design")).toBeInTheDocument();
    expect(screen.getByText("3")).toBeInTheDocument();
    expect(screen.getByText("₦25,000")).toBeInTheDocument();
    // Desktop and mobile totals both render.
    expect(screen.getAllByText("₦75,000").length).toBeGreaterThanOrEqual(1);
  });

  it("falls back to a placeholder when there is no description", () => {
    setup({ description: "" });

    expect(screen.getByText("No description")).toBeInTheDocument();
  });

  it("formats large amounts with thousands separators", () => {
    setup({ unitPrice: 1_250_000, total: 2_500_000, quantity: 2 });

    expect(screen.getByText("₦1,250,000")).toBeInTheDocument();
  });

  it("calls onEdit with the item id", async () => {
    const user = userEvent.setup();
    const { onEdit, onRemove } = setup();

    const buttons = screen.getAllByRole("button");
    await user.click(buttons[0]);

    expect(onEdit).toHaveBeenCalledWith("item-1");
    expect(onRemove).not.toHaveBeenCalled();
  });

  it("calls onRemove with the item id", async () => {
    const user = userEvent.setup();
    const { onEdit, onRemove } = setup();

    const buttons = screen.getAllByRole("button");
    await user.click(buttons[1]);

    expect(onRemove).toHaveBeenCalledWith("item-1");
    expect(onEdit).not.toHaveBeenCalled();
  });

  it("renders exactly two action buttons", () => {
    setup();

    expect(screen.getAllByRole("button")).toHaveLength(2);
  });
});
