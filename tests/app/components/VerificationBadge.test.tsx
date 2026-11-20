// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { pushMock, openModalMock, userState, searchParamsState } = vi.hoisted(() => ({
  pushMock: vi.fn(),
  openModalMock: vi.fn(),
  userState: { userData: null as any },
  searchParamsState: { redirect: null as string | null },
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock, replace: vi.fn() }),
  useSearchParams: () => ({
    get: (key: string) => (key === "redirect" ? searchParamsState.redirect : null),
  }),
}));
vi.mock("@/app/context/userData", () => ({
  useUserContextData: () => ({ userData: userState.userData }),
}));
vi.mock("@/app/context/verificationModalContext", () => ({
  useVerificationModal: () => ({ openVerificationModal: openModalMock, isOpen: false }),
}));

import VerificationBadge from "@/app/components/VerificationBadge";

function makeStatus(over: Record<string, any> = {}) {
  return {
    steps: {
      profile_region: "done",
      profile_purpose: "done",
      profile_business: "skipped",
      profile_preferences: "done",
      identity: "todo",
      pin: "locked",
      business: "skipped",
      account: "locked",
      ...(over.steps ?? {}),
    },
    next: "identity",
    blocked: null,
    complete: false,
    ...over,
  };
}

function mockStatus(payload: any, ok = true) {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({ ok, json: async () => payload }),
  );
}

beforeEach(() => {
  vi.unstubAllGlobals();
  pushMock.mockReset();
  openModalMock.mockReset();
  userState.userData = null;
  searchParamsState.redirect = null;
});

describe("VerificationBadge", () => {
  it("renders nothing when verification is complete", async () => {
    mockStatus(
      makeStatus({
        steps: { identity: "done", pin: "done", account: "done" },
        next: null,
        complete: true,
      }),
    );

    const { container } = render(<VerificationBadge />);

    await vi.waitFor(() => expect(container).toBeEmptyDOMElement());
  });

  it("asks a new user to complete identity verification", async () => {
    mockStatus(makeStatus());

    render(<VerificationBadge />);

    expect(await screen.findByText(/Complete your identity verification/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /verify now/i })).toBeInTheDocument();
  });

  it("opens the explainer modal for the identity step", async () => {
    const user = userEvent.setup();
    mockStatus(makeStatus());

    render(<VerificationBadge />);
    await user.click(await screen.findByRole("button", { name: /verify now/i }));

    expect(openModalMock).toHaveBeenCalledTimes(1);
    expect(pushMock).not.toHaveBeenCalled();
  });

  it("resumes at the PIN step after identity is verified", async () => {
    mockStatus(
      makeStatus({
        steps: { identity: "done", pin: "todo" },
        next: "pin",
      }),
    );

    render(<VerificationBadge />);

    expect(await screen.findByText(/set your 4-digit transaction PIN/i)).toBeInTheDocument();
    // The old badge hid itself once BVN was verified; this one must not.
    expect(screen.getByRole("button", { name: /set pin/i })).toBeInTheDocument();
  });

  it("resumes at the business step", async () => {
    mockStatus(
      makeStatus({
        steps: { identity: "done", pin: "done", business: "todo" },
        next: "business",
      }),
    );

    render(<VerificationBadge />);

    expect(await screen.findByText(/verify your business with your CAC number/i)).toBeInTheDocument();
  });

  it("resumes at the account step", async () => {
    mockStatus(
      makeStatus({
        steps: { identity: "done", pin: "done", business: "skipped", account: "todo" },
        next: "account",
      }),
    );

    render(<VerificationBadge />);

    expect(await screen.findByText(/finish setting up your account/i)).toBeInTheDocument();
  });

  it("navigates to the verification flow for a non-identity step", async () => {
    const user = userEvent.setup();
    mockStatus(makeStatus({ steps: { identity: "done", pin: "todo" }, next: "pin" }));

    render(<VerificationBadge />);
    await user.click(await screen.findByRole("button", { name: /set pin/i }));

    expect(pushMock).toHaveBeenCalledWith("/verification");
    expect(openModalMock).not.toHaveBeenCalled();
  });

  it("preserves a safe redirect param when opening the verification flow", async () => {
    const user = userEvent.setup();
    searchParamsState.redirect = "/dashboard/transactions?page=2";
    mockStatus(makeStatus({ steps: { identity: "done", pin: "todo" }, next: "pin" }));

    render(<VerificationBadge />);
    await user.click(await screen.findByRole("button", { name: /set pin/i }));

    expect(pushMock).toHaveBeenCalledWith(
      "/verification?redirect=%2Fdashboard%2Ftransactions%3Fpage%3D2",
    );
  });

  it("shows a review notice without an action", async () => {
    mockStatus(makeStatus({ steps: { identity: "review", pin: "locked" }, next: "identity" }));

    render(<VerificationBadge />);

    expect(await screen.findByText(/being reviewed/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /verify now/i })).not.toBeInTheDocument();
  });

  it("hides itself for region-blocked users", async () => {
    mockStatus(makeStatus({ blocked: "region", next: null }));

    const { container } = render(<VerificationBadge />);

    await vi.waitFor(() => expect(container).toBeEmptyDOMElement());
  });

  it("marks withdrawal verification as required and hides the dismiss button", async () => {
    mockStatus(makeStatus());

    render(<VerificationBadge variant="withdrawal" />);

    expect(await screen.findByText(/verification required/i)).toBeInTheDocument();
    expect(screen.getByText("Required")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /dismiss/i })).not.toBeInTheDocument();
  });

  it("falls back to the cached profile when the status request fails", async () => {
    mockStatus(null, false);
    userState.userData = { bvnVerification: "not_submitted", identityVerified: false };

    render(<VerificationBadge />);

    expect(await screen.findByText(/Complete your identity verification/i)).toBeInTheDocument();
  });

  it("hides when the fetch fails and the cached profile says verification is done", async () => {
    mockStatus(null, false);
    userState.userData = {
      bvnVerification: "verified",
      identityVerified: true,
      verificationCompleted: true,
      kycVerified: true,
    };

    const { container } = render(<VerificationBadge />);

    await vi.waitFor(() => expect(container).toBeEmptyDOMElement());
  });

  it("can be dismissed", async () => {
    const user = userEvent.setup();
    mockStatus(makeStatus());

    const { container } = render(<VerificationBadge />);
    await user.click(await screen.findByRole("button", { name: /dismiss/i }));

    expect(container).toBeEmptyDOMElement();
  });
});
