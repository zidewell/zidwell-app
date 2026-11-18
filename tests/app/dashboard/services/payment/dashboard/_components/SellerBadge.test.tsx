// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { SellerBadge, type SellerTier } from "@/app/dashboard/services/payment/dashboard/_components/SellerBadge";

describe("SellerBadge", () => {
  it("renders nothing for the starter tier", () => {
    const { container } = render(<SellerBadge tier="starter" />);
    expect(container).toBeEmptyDOMElement();
  });

  it("renders the verified seller badge for sme", () => {
    render(<SellerBadge tier="sme" />);

    expect(screen.getByText(/Verified Seller/)).toBeInTheDocument();
  });

  it("renders the premium seller badge for enterprise", () => {
    render(<SellerBadge tier="enterprise" />);

    expect(screen.getByText(/Premium Seller/)).toBeInTheDocument();
  });

  it("renders the growth partner badge for booster", () => {
    render(<SellerBadge tier="booster" />);

    expect(screen.getByText(/Growth Partner/)).toBeInTheDocument();
  });

  it("merges a custom className", () => {
    render(<SellerBadge tier="sme" className="ml-2" />);

    expect(screen.getByText(/Verified Seller/)).toHaveClass("ml-2");
  });

  it("survives an unknown tier without crashing", () => {
    const { container } = render(<SellerBadge tier={"unknown" as SellerTier} />);
    expect(container).toBeEmptyDOMElement();
  });
});
