// app/api/verify/status/route.ts
import { verifyRoute } from "@/lib/api/verify-route";
import { getKycStatus } from "@/lib/kyc/status";

export const dynamic = "force-dynamic";

export const GET = verifyRoute(async ({ user, respond }) => {
  return respond(await getKycStatus(user.id));
});