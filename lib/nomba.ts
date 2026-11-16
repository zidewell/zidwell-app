// lib/nomba.ts
// Nomba helper: token cache + virtual account creation / recovery.
// In KYC_MODE=mock no Nomba call is made: a deterministic fake account is returned instead,
// so development never burns sandbox accounts. Fake accounts are labelled "(SANDBOX)".
import { kycMode } from "@/lib/kyc/mode";
import { mockNombaAccount } from "@/lib/kyc/mock-providers";

let cachedToken: string | null = null;
let tokenExpiry = 0;

const TIMEOUT_MS = 25_000;

async function fetchT(url: string, init: RequestInit = {}): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

export async function getNombaToken(): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  if (cachedToken && now < tokenExpiry) return cachedToken;

  try {
    const response = await fetchT(`${process.env.NOMBA_URL}/v1/auth/token/issue`, {
      method: "POST",
      headers: {
        accountId: process.env.NOMBA_ACCOUNT_ID!,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        grant_type: "client_credentials",
        client_id: process.env.NOMBA_CLIENT_ID!,
        client_secret: process.env.NOMBA_PRIVATE_KEY!,
      }),
    });
    const data = await response.json();

    if (!response.ok) throw new Error(data.error_description || "Failed to get Nomba token");
    if (!data.data?.access_token) throw new Error("No access token in response");

    cachedToken = data.data.access_token as string;
    const expiresIn = data.expires_in || data.expiresIn || data.data.expires_in || 3600;
    tokenExpiry = now + Number(expiresIn) - 300;
    return cachedToken;
  } catch (error) {
    cachedToken = null;
    tokenExpiry = 0;
    throw error;
  }
}

export interface NombaAccount {
  bankName: string;
  bankAccountName: string;
  bankAccountNumber: string;
  accountRef: string;
}

export async function createNombaAccount(params: {
  accountName: string;
  accountRef: string; // the user's UUID. Nomba echoes it in webhooks
  bvn: string;
}): Promise<{ ok: boolean; account?: NombaAccount; error?: string; raw?: any }> {
  if (kycMode() === "mock") {
    return { ok: true, account: mockNombaAccount(params.accountRef, params.accountName) };
  }
  try {
    const token = await getNombaToken();
    const res = await fetchT(`${process.env.NOMBA_URL}/v1/accounts/virtual`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        accountId: process.env.NOMBA_ACCOUNT_ID!,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        accountName: params.accountName,
        accountRef: params.accountRef,
        bvn: params.bvn,
      }),
    });
    const raw = await res.json();

    if (!res.ok || !raw?.data) {
      return {
        ok: false,
        error: raw?.message || raw?.error_description || "Nomba account creation failed",
        raw,
      };
    }
    return {
      ok: true,
      account: {
        bankName: raw.data.bankName,
        bankAccountName: raw.data.bankAccountName,
        bankAccountNumber: raw.data.bankAccountNumber,
        accountRef: raw.data.accountRef || params.accountRef,
      },
      raw,
    };
  } catch (err: any) {
    console.error("[NOMBA] Create account exception:", err.message);
    return { ok: false, error: err.message };
  }
}

/**
 * Recovery path: an earlier attempt created the account at Nomba but our DB write failed.
 * TODO: confirm this endpoint + response shape against the Nomba docs for your account.
 */
export async function fetchNombaAccountByRef(accountRef: string): Promise<NombaAccount | null> {
  if (kycMode() === "mock") return null; // mock accounts are never half-created
  try {
    const token = await getNombaToken();
    const res = await fetchT(
      `${process.env.NOMBA_URL}/v1/accounts/virtual/${encodeURIComponent(accountRef)}`,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          accountId: process.env.NOMBA_ACCOUNT_ID!,
        },
      },
    );
    const raw = await res.json();
    const d = raw?.data;
    if (!res.ok || !d?.bankAccountNumber) return null;
    return {
      bankName: d.bankName,
      bankAccountName: d.bankAccountName,
      bankAccountNumber: d.bankAccountNumber,
      accountRef: d.accountRef || accountRef,
    };
  } catch {
    return null;
  }
}