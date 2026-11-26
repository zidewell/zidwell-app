// lib/generate-receipt.ts

const outflowTypes = [
  "transfer",
  "withdrawal",
  "debit",
  "airtime",
  "data",
  "electricity",
  "cable",
  "p2p_transfer",
  "p2p_debit",
];

function isOutflow(type?: string): boolean {
  return outflowTypes.includes((type || "").toLowerCase());
}

function pickFullNarration(...candidates: unknown[]): string | null {
  const strings = candidates
    .filter((v): v is string => typeof v === "string")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  if (strings.length === 0) return null;

  // Prefer the longest non-empty narration string in case one field is truncated
  return strings.reduce((longest, current) =>
    current.length > longest.length ? current : longest
  );
}

function getNarration(tx: any): string | null {
  if (!tx) return null;
  return pickFullNarration(
    tx.narration,
    tx.description,
    tx.meta?.narration,
    tx.external_response?.narration,
    tx.external_response?.meta?.narration,
    tx.external_response?.description,
    tx.external_response?.data?.transaction?.narration,
    tx.external_response?.withdrawal_details?.narration
  );
}

function getStatusMeta(status: string) {
  const s = (status || "pending").toLowerCase();
  if (s === "success" || s === "completed")
    return {
      title: "Transfer Successful",
      message: "Your transaction has been completed successfully.",
      statusClass: "success",
      color: "#E5B333",
    };
  if (s === "processing")
    return {
      title: "Transfer Processing",
      message: "Your transaction is currently processing.",
      statusClass: "pending",
      color: "#f5a524",
    };
  if (s === "pending")
    return {
      title: "Transfer Pending",
      message: "Your transaction is being processed.",
      statusClass: "pending",
      color: "#f5a524",
    };
  return {
    title: "Transfer Failed",
    message: "Transaction could not be completed.",
    statusClass: "failed",
    color: "#ff3b30",
  };
}

function getSenderName(tx: any) {
  return (
    tx.sender?.name ||
    tx.from_name ||
    tx.external_response?.senderName ||
    tx.external_response?.data?.sender?.name ||
    tx.external_response?.sender?.name ||
    null
  );
}

function getSenderEmail(tx: any) {
  return (
    tx.sender?.email ||
    tx.from_email ||
    tx.external_response?.data?.customer?.senderEmail ||
    tx.external_response?.metadata?.sender_email ||
    null
  );
}

function getSenderAccount(tx: any) {
  return (
    tx.sender?.accountNumber ||
    tx.sender?.account_number ||
    tx.from_account ||
    tx.external_response?.customerBillerId ||
    tx.external_response?.withdrawal_details?.account_number ||
    tx.external_response?.data?.customer?.accountNumber ||
    null
  );
}

function getReceiverName(tx: any) {
  return (
    tx.receiver?.name ||
    tx.to_name ||
    tx.external_response?.recipientName ||
    tx.external_response?.data?.receiver?.name ||
    tx.external_response?.receiver?.name ||
    null
  );
}

function getReceiverEmail(tx: any) {
  return (
    tx.receiver?.email ||
    tx.to_email ||
    tx.external_response?.data?.customer?.recipientEmail ||
    tx.external_response?.metadata?.recipient_email ||
    null
  );
}

function getReceiverAccount(tx: any) {
  return (
    tx.receiver?.accountNumber ||
    tx.receiver?.account_number ||
    tx.to_account ||
    tx.external_response?.accountNumber ||
    tx.external_response?.receiver_details?.account_number ||
    tx.external_response?.data?.transaction?.aliasAccountNumber ||
    null
  );
}

function isNombaRawTransaction(n: any): boolean {
  if (!n || typeof n !== "object") return false;
  return Boolean(
    n.nomba_request ||
      n.merchant?.walletId ||
      n.timeCreated ||
      n.timeCompleted ||
      n.fixedCharge !== undefined ||
      n.amountCharged !== undefined ||
      n.recipientName ||
      n.senderName ||
      (typeof n.id === "string" && n.id.startsWith("API-TRANSFER-"))
  );
}

function resolveTimestamp(tx: any): string {
  const raw =
    tx?.created_at ||
    tx?.timeCreated ||
    tx?.timeCompleted ||
    tx?.updated_at ||
    tx?.external_response?.timeCreated ||
    tx?.external_response?.timeCompleted ||
    tx?.external_response?.created_at;

  if (raw) {
    const parsed = new Date(raw);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed.toISOString();
    }
  }
  return new Date().toISOString();
}

function formatReceiptDate(timestamp: unknown): string {
  const rawStr = typeof timestamp === "string" ? timestamp : "";
  const dateObj = timestamp ? new Date(timestamp as string | number) : new Date();

  if (Number.isNaN(dateObj.getTime())) {
    return rawStr || "N/A";
  }

  const datePart = dateObj.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "Africa/Lagos",
  });

  const timePart = dateObj.toLocaleTimeString("en-US", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
    timeZone: "Africa/Lagos",
  });

  return `${datePart} • ${timePart}`;
}

async function getBase64Logo(): Promise<string> {
  try {
    const response = await fetch("/logo.png");
    if (!response.ok) return "";
    const blob = await response.blob();
    return await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(reader.result as string);
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  } catch {
    return "";
  }
}

function escapeHtml(str: string): string {
  if (!str) return "";
  return String(str).replace(/[&<>]/g, (m) =>
    m === "&" ? "&amp;" : m === "<" ? "&lt;" : "&gt;"
  );
}

// ─── Normalize a Nomba API transaction into the shape the receipt
//     template expects (same as a DB `transactions` row). ───
export function normalizeNombaTransaction(n: any): any {
  if (!n) return n;

  const meta = n.meta ?? n.nomba_request?.data?.meta ?? {};

  // ── Amounts ────────────────────────────────────────────────
  const amount =
    Number(n.amount) ||
    Number(n.transactionAmount) ||
    0;

  // Fee: flat shape uses `fixedCharge`, nested uses fee_breakdown / nomba_fee
  let fee = 0;
  if (n.fixedCharge !== undefined && n.fixedCharge !== null) {
    fee = Number(n.fixedCharge) || 0;
  } else {
    const fb = n.fee_breakdown ?? n.nomba_request?.data?.fee_breakdown;
    if (fb?.app_fee !== undefined) fee = Number(fb.app_fee) || 0;
    else if (n.nomba_fee !== undefined) fee = Number(n.nomba_fee) || 0;
    else if (fb?.nomba_fee !== undefined) fee = Number(fb.nomba_fee) || 0;
  }

  const totalDeduction =
    Number(n.amountCharged) ||
    Number(n.amount_charged) ||
    Number(n.total_deduction) ||
    amount;

  // ── Status ─────────────────────────────────────────────────
  const status = String(
    n.status ?? n.nomba_request?.data?.status ?? "pending"
  ).toLowerCase();

  // ── Timestamps ─────────────────────────────────────────────
  const timeStr = resolveTimestamp(n);

  // ── IDs ────────────────────────────────────────────────────
  const reference =
    n.id ||
    n.merchantTxRef ||
    n.sessionId ||
    meta.merchantTxRef ||
    "";
  const merchantTxRef =
    n.merchantTxRef || meta.merchantTxRef || null;

  // ── Narration (full text) ──────────────────────────────────
  const narration =
    pickFullNarration(
      n.narration,
      meta.narration,
      n.description,
      n.nomba_request?.data?.transaction?.narration,
      n.nomba_request?.narration,
      n.gatewayMessage,
      meta.gatewayMessage
    ) ||
    n.transactionCategory ||
    meta.recipientName ||
    meta.sender_name ||
    null;

  // ── Sender ─────────────────────────────────────────────────
  const senderName =
    n.senderName ||
    meta.sender_name ||
    n.customer?.senderName ||
    null;
  const senderAccount =
    n.customerBillerId ||
    meta.sender_account ||
    meta.sender_account_number ||
    n.customer?.accountNumber ||
    null;
  const senderBank =
    n.bankName && n.type === "transfer" && !n.recipientName
      ? n.bankName
      : meta.sender_bank ||
        n.customer?.bankName ||
        null;

  // ── Receiver ───────────────────────────────────────────────
  const receiverName =
    n.recipientName ||
    meta.recipientName ||
    n.customer?.recipientName ||
    null;
  const receiverAccount =
    n.accountNumber ||
    meta.recipient_account ||
    meta.recipient_account_number ||
    null;
  const receiverBank =
    n.bankName ||
    meta.recipient_bank ||
    n.customer?.bankName ||
    null;

  return {
    id: n.id,
    reference,
    merchant_tx_ref: merchantTxRef,
    type: n.type ?? "transfer",
    amount,
    fee,
    total_deduction: totalDeduction,
    status,
    narration,
    description: narration,
    created_at: timeStr,
    sender:
      senderName || senderAccount
        ? {
            name: senderName,
            accountNumber: senderAccount,
            bank: senderBank,
          }
        : null,
    receiver:
      receiverName || receiverAccount
        ? {
            name: receiverName,
            accountNumber: receiverAccount,
            bank: receiverBank,
          }
        : null,
    external_response: n,
  };
}

function buildReceiptHtml(transaction: any, logoBase64: string): string {
  const tx = isNombaRawTransaction(transaction)
    ? normalizeNombaTransaction(transaction)
    : transaction;

  const amount = Number(tx.amount) || 0;
  const receiptDisplay = `₦${Math.abs(amount).toLocaleString("en-NG", {
    minimumFractionDigits: 2,
  })}`;

  const narration = getNarration(tx);
  const statusMeta = getStatusMeta(tx.status);
  const transactionIdDisplay =
    tx.reference || tx.merchant_tx_ref || tx.id || "";

  const formattedDate = formatReceiptDate(
    tx.created_at || tx.timeCreated || tx.timeCompleted
  );

  const senderName = getSenderName(tx);
  const senderEmail = getSenderEmail(tx);
  const senderAccount = getSenderAccount(tx);
  const receiverName = getReceiverName(tx);
  const receiverEmail = getReceiverEmail(tx);
  const receiverAccount = getReceiverAccount(tx);
  const feeAmount = Number(tx.fee ?? tx.fixedCharge ?? 0) || 0;
  const logoSrc = logoBase64 || "/logo.png";

  let statusIconSvg = "";
  if (statusMeta.statusClass === "success") {
    statusIconSvg = `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><circle cx="12" cy="12" r="10" fill="#E5B333"/><path d="M8 12L11 15L16 9" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  } else if (statusMeta.statusClass === "pending") {
    statusIconSvg = `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><circle cx="12" cy="12" r="10" fill="#f5a524"/><circle cx="12" cy="12" r="3" fill="white"/><path d="M12 8V12L14 14" stroke="white" stroke-width="2" stroke-linecap="round"/></svg>`;
  } else {
    statusIconSvg = `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><circle cx="12" cy="12" r="10" fill="#ff3b30"/><path d="M15 9L9 15" stroke="white" stroke-width="2" stroke-linecap="round"/><path d="M9 9L15 15" stroke="white" stroke-width="2" stroke-linecap="round"/></svg>`;
  }

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<title>Zidwell Receipt | ${escapeHtml(String(transactionIdDisplay))}</title>
<style>
  * { margin: 0; padding: 0; box-sizing: border-box; font-family: 'Arial', 'Helvetica', sans-serif; }
  body { background: #101010; display: flex; justify-content: center; padding: 30px 20px; }
  .receipt { width: 550px; background: #fff; border: 2px solid ${statusMeta.color}; border-radius: 20px; overflow: hidden; box-shadow: 0 15px 40px rgba(0,0,0,0.3); }
  .header { height: 120px; position: relative; display: flex; justify-content: center; align-items: flex-start; }
  .header::after { content: ""; position: absolute; bottom: 0; left: 50%; transform: translateX(-50%); width: 280px; height: 130px; background: #101010; border: 2px solid #E5B333; clip-path: polygon(0 0, 100% 0, 88% 100%, 12% 100%); border-radius: 0 0 240px 240px; }
  .logo { position: relative; z-index: 2; }
  .logo img { width: 130px; }
  .content { padding: 30px 40px 30px; }
  .status-icon { width: 48px; height: 48px; margin: 0 auto 20px; display: flex; justify-content: center; align-items: center; }
  .status-icon svg { width: 48px; height: 48px; }
  .title { text-align: center; }
  .title h1 { font-size: 25px; margin-bottom: 10px; }
  .title p { color: #777; }
  .divider { display: flex; align-items: center; gap: 8px; margin: 20px 0; }
  .divider-line { flex: 1; height: 1px; background: #E5B333; }
  .dot { width: 5px; height: 5px; border-radius: 50%; background: #E5B333; }
  .amount { text-align: center; }
  .amount-label { color: #777; text-transform: uppercase; letter-spacing: 1px; }
  .amount-value { font-size: 30px; font-weight: 700; margin-top: 10px; }
  .section-title { display: flex; align-items: center; gap: 15px; margin: 40px 0 25px; }
  .section-title .line { flex: 1; height: 1px; background: #E5B333; }
  .section-title span { color: #E5B333; font-weight: 600; text-transform: uppercase; }
  .detail-row { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; padding: 20px 0; border-bottom: 1px solid #f0e0a3; }
  .detail-row-last { border-bottom: none; }
  .left { display: flex; gap: 15px; align-items: flex-start; min-width: 0; }
  .icon { width: 42px; height: 42px; flex: 0 0 42px; background: #101010; border-radius: 50%; color: #E5B333; display: flex; justify-content: center; align-items: center; }
  .detail-title { font-size: 15px; color: #444; }
  .detail-value { font-weight: 600; margin-top: 4px; overflow-wrap: anywhere; word-break: break-word; }

  .narration-row {
    display: block;
    width: 100%;
  }
  .narration-row .left {
    display: flex;
    align-items: flex-start;
    width: 100%;
    min-width: 0;
    gap: 15px;
  }
  .narration-content {
    flex: 1;
    min-width: 0;
    overflow: visible;
  }
  .narration-content .detail-value {
    font-weight: 400;
    font-size: 14px;
    line-height: 1.6;
    white-space: pre-wrap;
    overflow: visible;
    overflow-wrap: anywhere;
    word-break: break-word;
    max-width: 100%;
  }

  .sub { color: #777; font-size: 14px; overflow-wrap: anywhere; }
  .right { font-weight: 600; text-align: right; flex-shrink: 0; }
  .footer { height: 50px; color: #fff; font-size:12px; display: flex; justify-content: center; align-items: center; position: relative; background: #101010; }
  .footer::before { content: ""; position: absolute; top: -40px; left: 0; width: 100%; height: 80px; background: #101010; border-top: 2px solid #E5B333; border-top-left-radius: 70%; border-top-right-radius: 70%; }
  .footer span { position: relative; z-index: 2; }
</style>
</head>
<body>
<div class="receipt">
  <div class="header"><div class="logo"><img src="${escapeHtml(logoSrc)}" alt="Zidwell Logo"></div></div>
  <div class="content">
    <div class="status-icon">${statusIconSvg}</div>
    <div class="title"><h1>${escapeHtml(statusMeta.title)}</h1><p>${escapeHtml(statusMeta.message)}</p></div>
    <div class="divider"><div class="divider-line"></div><div class="dot"></div><div class="dot"></div><div class="dot"></div><div class="divider-line"></div></div>
    <div class="amount"><div class="amount-label">Amount</div><div class="amount-value">${escapeHtml(receiptDisplay)}</div></div>
    <div class="section-title"><div class="line"></div><span>Transaction Details</span><div class="line"></div></div>

    <div class="detail-row">
      <div class="left">
        <div class="icon"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg></div>
        <div><div class="detail-title">Date & Time</div></div>
      </div>
      <div class="right">${escapeHtml(formattedDate)}</div>
    </div>

    ${
      senderName
        ? `<div class="detail-row">
      <div class="left">
        <div class="icon"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/></svg></div>
        <div><div class="detail-title">From</div><div class="detail-value">${escapeHtml(senderName)}</div>${senderEmail ? `<div class="sub">${escapeHtml(senderEmail)}</div>` : ""}</div>
      </div>
      ${senderAccount ? `<div class="right">${escapeHtml(senderAccount)}</div>` : '<div class="right"></div>'}
    </div>`
        : ""
    }

    ${
      receiverName
        ? `<div class="detail-row">
      <div class="left">
        <div class="icon"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="5" x2="12" y2="19"/><polyline points="19 12 12 19 5 12"/></svg></div>
        <div><div class="detail-title">To</div><div class="detail-value">${escapeHtml(receiverName)}</div>${receiverEmail ? `<div class="sub">${escapeHtml(receiverEmail)}</div>` : ""}</div>
      </div>
      ${receiverAccount ? `<div class="right">${escapeHtml(receiverAccount)}</div>` : '<div class="right"></div>'}
    </div>`
        : ""
    }

    ${
      narration
        ? `<div class="detail-row narration-row">
      <div class="left">
        <div class="icon"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg></div>
        <div class="narration-content">
          <div class="detail-title">Narration</div>
          <div class="detail-value">${escapeHtml(String(narration))}</div>
        </div>
      </div>
    </div>`
        : ""
    }

    ${
      feeAmount > 0
        ? `<div class="detail-row">
      <div class="left">
        <div class="icon"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg></div>
        <div><div class="detail-title">Fee</div></div>
      </div>
      <div class="right">₦${Number(feeAmount).toLocaleString("en-NG", { minimumFractionDigits: 2 })}</div>
    </div>`
        : ""
    }

    <div class="detail-row detail-row-last">
      <div class="left">
        <div class="icon"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg></div>
        <div><div class="detail-title">Transaction ID</div><div class="detail-value">${escapeHtml(String(transactionIdDisplay))}</div></div>
      </div>
    </div>
  </div>
  <div class="footer"><span>Thank you for using Zidwell.</span></div>
</div>
</body>
</html>`;
}

export async function downloadTransactionReceipt(transaction: any) {
  const logoBase64 = await getBase64Logo();
  const receiptHTML = buildReceiptHtml(transaction, logoBase64);
  const transactionIdDisplay =
    transaction?.reference ||
    transaction?.merchant_tx_ref ||
    transaction?.id ||
    "receipt";

  const response = await fetch("/api/generate-pdf", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ html: receiptHTML }),
  });

  if (!response.ok) throw new Error("Failed to generate PDF");

  const pdfBlob = await response.blob();
  const url = URL.createObjectURL(pdfBlob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `zidwell-receipt-${transactionIdDisplay}.pdf`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
