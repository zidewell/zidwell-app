// @vitest-environment jsdom
import { createRef } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { Button, buttonVariants } from "@/app/components/ui/button";

describe("Button", () => {
  it("renders a button with its label", () => {
    render(<Button>Save changes</Button>);

    const btn = screen.getByRole("button", { name: "Save changes" });
    expect(btn).toBeInTheDocument();
  });

  it("applies the default variant and size", () => {
    render(<Button>Default</Button>);

    const btn = screen.getByRole("button");
    expect(btn).toHaveClass("bg-primary");
    expect(btn).toHaveClass("h-10", "px-4");
  });

  it("applies the requested variant", () => {
    render(<Button variant="destructive">Delete</Button>);

    const btn = screen.getByRole("button");
    expect(btn).toHaveClass("bg-destructive");
    expect(btn).not.toHaveClass("bg-primary");
  });

  it("applies the requested size", () => {
    render(<Button size="lg">Big</Button>);

    expect(screen.getByRole("button")).toHaveClass("h-11", "px-8");
  });

  it("merges a custom className and lets it win over a conflicting utility", () => {
    render(<Button className="px-2">Tight</Button>);

    const btn = screen.getByRole("button");
    expect(btn).toHaveClass("px-2");
    expect(btn).not.toHaveClass("px-4");
  });

  it("renders its child instead of a button when asChild is set", () => {
    render(
      <Button asChild>
        <a href="/invoices">Invoices</a>
      </Button>,
    );

    const link = screen.getByRole("link", { name: "Invoices" });
    expect(link).toHaveAttribute("href", "/invoices");
    expect(link).toHaveClass("bg-primary");
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("calls onClick when clicked", async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    render(<Button onClick={onClick}>Pay</Button>);

    await user.click(screen.getByRole("button", { name: "Pay" }));

    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("does not call onClick when disabled", async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    render(
      <Button disabled onClick={onClick}>
        Pay
      </Button>,
    );

    const btn = screen.getByRole("button", { name: "Pay" });
    expect(btn).toBeDisabled();
    await user.click(btn);

    expect(onClick).not.toHaveBeenCalled();
  });

  it("forwards its ref to the DOM node", () => {
    const ref = createRef<HTMLButtonElement>();
    render(<Button ref={ref}>Ref</Button>);

    expect(ref.current).toBeInstanceOf(HTMLButtonElement);
  });

  it("passes through native button attributes", () => {
    render(<Button type="submit" data-testid="submit" aria-label="Submit invoice" />);

    const btn = screen.getByTestId("submit");
    expect(btn).toHaveAttribute("type", "submit");
    expect(btn).toHaveAttribute("aria-label", "Submit invoice");
  });
});

describe("buttonVariants", () => {
  it("returns the default class list", () => {
    const classes = buttonVariants();

    expect(classes).toContain("bg-primary");
    expect(classes).toContain("h-10");
  });

  it("returns the Zidwell custom variant", () => {
    expect(buttonVariants({ variant: "zidwell-primary" })).toContain(
      "bg-(--color-accent-yellow)",
    );
  });
});
