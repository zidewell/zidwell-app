// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const { fromMock } = vi.hoisted(() => ({ fromMock: vi.fn() }));

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({ from: fromMock }),
}));

import { GET } from "@/app/api/(invoice)/check-remaning-free-invoice/route";

const url = (userId?: string) =>
  new Request(
    `http://localhost/api/check-remaning-free-invoice${userId ? `?userId=${encodeURIComponent(userId)}` : ""}`,
  );

/**
 * The handler performs two shapes of query:
 *   users.select(...).eq(...).single()        -> resolves
 *   users.update(...).eq(...)                 -> resolves
 */
function mockClient(single: { data: any; error: any }, updateCalls: any[] = []) {
  fromMock.mockImplementation(() => {
    const builder: any = {
      select: () => builder,
      eq: () => builder,
      single: async () => single,
      update: (payload: any) => {
        updateCalls.push(payload);
        return builder;
      },
      then: (resolve: any) => Promise.resolve({ data: null, error: null }).then(resolve),
    };
    return builder;
  });
}

const json = async (res: Response) => ({ status: res.status, body: await res.json() });

describe("GET /api/check-remaning-free-invoice", () => {
  beforeEach(() => {
    fromMock.mockReset();
  });

  it("requires a userId", async () => {
    const res = await json(await GET(url()));

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("User ID is required");
    expect(fromMock).not.toHaveBeenCalled();
  });

  it("reports the remaining free invoices", async () => {
    mockClient({ data: { free_invoices_left: 3, total_invoices_created: 7 }, error: null });

    const res = await json(await GET(url("u1")));

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      success: true,
      freeInvoicesLeft: 3,
      totalInvoicesCreated: 7,
      freeInvoiceLimit: 10,
      hasFreeInvoices: true,
    });
  });

  it("reports no free invoices left at zero", async () => {
    mockClient({ data: { free_invoices_left: 0, total_invoices_created: 10 }, error: null });

    const res = await json(await GET(url("u1")));

    expect(res.body.hasFreeInvoices).toBe(false);
    expect(res.body.freeInvoicesLeft).toBe(0);
  });

  it("initialises a legacy user that has no counter yet", async () => {
    const updates: any[] = [];
    mockClient({ data: { free_invoices_left: null, total_invoices_created: 4 }, error: null }, updates);

    const res = await json(await GET(url("u1")));

    expect(updates).toEqual([{ free_invoices_left: 10, total_invoices_created: 4 }]);
    expect(res.body.freeInvoicesLeft).toBe(10);
    expect(res.body.hasFreeInvoices).toBe(true);
  });

  it("defaults to the free tier when the user lookup fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mockClient({ data: null, error: { message: "no rows" } });

    const res = await json(await GET(url("u1")));

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      success: true,
      freeInvoicesLeft: 10,
      totalInvoicesCreated: 0,
      freeInvoiceLimit: 10,
      hasFreeInvoices: true,
    });
  });

  it("treats a null counter as zero created invoices", async () => {
    mockClient({ data: { free_invoices_left: 5, total_invoices_created: null }, error: null });

    const res = await json(await GET(url("u1")));

    expect(res.body.totalInvoicesCreated).toBe(0);
  });
});
