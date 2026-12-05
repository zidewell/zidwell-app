// app/lib/receipt-generator.ts
// Shared receipt generation utilities

export interface TransactionReceiptData {
  id: string;
  reference?: string;
  merchant_tx_ref?: string;
  type?: string;
  status?: string;
  amount?: number;
  fee?: number;
  total_deduction?: number;
  created_at?: string;
  narration?: string;
  description?: string;
  sender?: { name?: string; email?: string; accountNumber?: string; account_number?: string; bank?: string; bankName?: string };
  receiver?: { name?: string; email?: string; accountNumber?: string; account_number?: string; bank?: string; bankName?: string };
  from_name?: string;
  from_email?: string;
  from_account?: string;
  from_bank?: string;
  to_name?: string;
  to_email?: string;
  to_account?: string;
  to_bank?: string;
  external_response?: any;
}

export interface StatusMeta {
  title: string;
  message: string;
  statusClass: 'success' | 'pending' | 'failed';
  color: string;
}

export interface FormattedAmount {
  display: string;
  signedDisplay: string;
  receiptDisplay: string;
  isOutflow: boolean;
  rawAmount: number;
}

export const inflowTypes = [
  "deposit",
  "virtual_account_deposit",
  "card_deposit",
  "p2p_received",
  "p2p_credit",
  "referral",
  "referral_reward",
];

export const outflowTypes = [
  "withdrawal",
  "debit",
  "airtime",
  "data",
  "electricity",
  "cable",
  "transfer",
  "p2p_transfer",
  "p2p_debit",
];

export function isOutflow(type?: string): boolean {
  return outflowTypes.includes(type?.toLowerCase() || "");
}

export const statusConfig: Record<string, { label: string; className: string }> = {
  success: {
    label: "Completed",
    className:
      "bg-(--color-accent-yellow)/20 text-(--color-accent-yellow) border-(--color-accent-yellow)/30 dark:bg-(--color-accent-yellow)/20 dark:text-(--color-accent-yellow) dark:border-(--color-accent-yellow)/30",
  },
  pending: {
    label: "Pending",
    className:
      "bg-amber-100 text-amber-800 border-amber-200 dark:bg-amber-900/30 dark:text-amber-400 dark:border-amber-800",
  },
  failed: {
    label: "Failed",
    className:
      "bg-red-100 text-red-800 border-red-200 dark:bg-red-900/30 dark:text-red-400 dark:border-red-800",
  },
  processing: {
    label: "Processing",
    className:
      "bg-blue-100 text-blue-800 border-blue-200 dark:bg-blue-900/30 dark:text-blue-400 dark:border-blue-800",
  },
};

export function isEligibleForReceipt(transaction: TransactionReceiptData): boolean {
  return (transaction.status?.toLowerCase() || "") === "success";
}

export function formatAmount(transaction: TransactionReceiptData): FormattedAmount {
  const isOutflowTransaction = isOutflow(transaction.type);
  const amount = Number(transaction.amount) || 0;

  const currency = new Intl.NumberFormat("en-NG", {
    style: "currency",
    currency: "NGN",
    minimumFractionDigits: 2,
  }).format(Math.abs(amount));

  return {
    display: currency,
    signedDisplay: `${isOutflowTransaction ? "-" : "+"}${currency}`,
    receiptDisplay: `₦${Math.abs(amount).toLocaleString("en-NG", { minimumFractionDigits: 2 })}`,
    isOutflow: isOutflowTransaction,
    rawAmount: amount,
  };
}

export function getStatusMeta(status?: string): StatusMeta {
  const s = (status || "pending").toLowerCase();
  if (s === "success") return { title: "Transfer Successful", message: "Your transaction has been completed successfully.", statusClass: "success", color: "#E5B333" };
  if (s === "pending") return { title: "Transfer Pending", message: "Your transaction is being processed.", statusClass: "pending", color: "#f5a524" };
  return { title: "Transfer Failed", message: "Transaction could not be completed.", statusClass: "failed", color: "#ff3b30" };
}

export function getNarration(tx: TransactionReceiptData): string | null {
  if (tx.narration) return tx.narration;
  if (tx.description) return tx.description;
  if (tx.external_response?.data?.transaction?.narration) return tx.external_response.data.transaction.narration;
  if (tx.external_response?.narration) return tx.external_response.narration;
  if (tx.external_response?.withdrawal_details?.narration) return tx.external_response.withdrawal_details.narration;
  return null;
}

// Sender helpers
export const getSenderName = (tx: TransactionReceiptData) => 
  tx.sender?.name || tx.from_name || tx.external_response?.data?.sender?.name || tx.external_response?.sender?.name || null;

export const getSenderEmail = (tx: TransactionReceiptData) => 
  tx.sender?.email || tx.from_email || tx.external_response?.data?.customer?.senderEmail || tx.external_response?.metadata?.sender_email || null;

export const getSenderAccount = (tx: TransactionReceiptData) => 
  tx.sender?.accountNumber || tx.sender?.account_number || tx.from_account || tx.external_response?.withdrawal_details?.account_number || tx.external_response?.data?.customer?.accountNumber || null;

export const getSenderBank = (tx: TransactionReceiptData) => 
  tx.sender?.bank || tx.sender?.bankName || tx.from_bank || tx.external_response?.withdrawal_details?.bank_name || tx.external_response?.data?.sender?.bank || null;

// Receiver helpers
export const getReceiverName = (tx: TransactionReceiptData) => 
  tx.receiver?.name || tx.to_name || tx.external_response?.data?.receiver?.name || tx.external_response?.receiver?.name || null;

export const getReceiverEmail = (tx: TransactionReceiptData) => 
  tx.receiver?.email || tx.to_email || tx.external_response?.data?.customer?.recipientEmail || tx.external_response?.metadata?.recipient_email || null;

export const getReceiverAccount = (tx: TransactionReceiptData) => 
  tx.receiver?.accountNumber || tx.receiver?.account_number || tx.to_account || tx.external_response?.receiver_details?.account_number || tx.external_response?.data?.transaction?.aliasAccountNumber || null;

export const getReceiverBank = (tx: TransactionReceiptData) => 
  tx.receiver?.bank || tx.receiver?.bankName || tx.to_bank || tx.external_response?.receiver_details?.bank_name || tx.external_response?.data?.receiver?.bank || null;

// Format date for display
export function formatTransactionDate(createdAt: string): string {
  const dateObj = new Date(createdAt);
  return `${dateObj.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })} • ${dateObj.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })}`;
}

export function getTransactionIdDisplay(tx: TransactionReceiptData): string {
  return tx.reference || tx.merchant_tx_ref || tx.id;
}

// Status icon SVG
export function getStatusIcon(statusClass: StatusMeta['statusClass']): string {
  if (statusClass === 'success') {
    return `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
      <circle cx="12" cy="12" r="10" fill="#E5B333" stroke="none"/>
      <path d="M8 12L11 15L16 9" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>`;
  } else if (statusClass === 'pending') {
    return `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
      <circle cx="12" cy="12" r="10" fill="#f5a524" stroke="none"/>
      <circle cx="12" cy="12" r="3" fill="white"/>
      <path d="M12 8V12L14 14" stroke="white" stroke-width="2" stroke-linecap="round"/>
    </svg>`;
  } else {
    return `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
      <circle cx="12" cy="12" r="10" fill="#ff3b30" stroke="none"/>
      <path d="M15 9L9 15" stroke="white" stroke-width="2" stroke-linecap="round"/>
      <path d="M9 9L15 15" stroke="white" stroke-width="2" stroke-linecap="round"/>
    </svg>`;
  }
}

// Escape HTML for safety
export function escapeHtml(str: string): string {
  if (!str) return '';
  return str.replace(/[&<>]/g, (m) => {
    if (m === '&') return '&amp;';
    if (m === '<') return '&lt;';
    if (m === '>') return '&gt;';
    return m;
  });
}

// Generate receipt HTML
export function generateReceiptHTML(params: {
  logoSrc: string;
  statusMeta: StatusMeta;
  statusIconSvg: string;
  amountInfo: FormattedAmount;
  formattedDate: string;
  transactionIdDisplay: string;
  senderName?: string | null;
  senderEmail?: string | null;
  senderAccount?: string | null;
  senderBank?: string | null;
  receiverName?: string | null;
  receiverEmail?: string | null;
  receiverAccount?: string | null;
  receiverBank?: string | null;
  narration?: string | null;
  feeAmount: number;
}): string {
  const { logoSrc, statusMeta, statusIconSvg, amountInfo, formattedDate, transactionIdDisplay, senderName, senderEmail, senderAccount, senderBank, receiverName, receiverEmail, receiverAccount, receiverBank, narration, feeAmount } = params;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Zidwell Receipt | ${transactionIdDisplay}</title>
<style>
  * { margin: 0; padding: 0; box-sizing: border-box; font-family: 'Arial', 'Helvetica', sans-serif; }
  body { background: #101010; display: flex; justify-content: center; padding: 30px 20px; }
  .receipt { width: 550px; background: #fff; border: 2px solid ${statusMeta.color}; border-radius: 20px; overflow: hidden; box-shadow: 0 15px 40px rgba(0, 0, 0, 0.3); }
  .header { height: 120px; position: relative; display: flex; justify-content: center; align-items: flex-start; }
  .header::after { content: ""; position: absolute; bottom: 0px; left: 50%; transform: translateX(-50%); width: 280px; height: 130px; background: #101010; border: 2px solid #E5B333; clip-path: polygon(0 0, 100% 0, 88% 100%, 12% 100%); border-radius: 0 0 240px 240px; }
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
  .section-title { display: flex; align-items: center; gap: 15px; margin: 25px 0 15px; }
  .section-title .line { flex: 1; height: 1px; background: #E5B333; }
  .section-title span { color: #E5B333; font-weight: 600; text-transform: uppercase; font-size: 13px; }
  .detail-row { display: flex; justify-content: space-between; padding: 10px 0; border-bottom: 1px solid #f0e0a3; }
  .detail-row-last { border-bottom: none; }
  .left { display: flex; gap: 15px; align-items: center; flex: 1; }
  .icon { width: 42px; height: 42px; background: #101010; border-radius: 50%; color: #E5B333; display: flex; justify-content: center; align-items: center; flex-shrink: 0; }
  .icon svg { width: 20px; height: 20px; }
  .detail-title { font-size: 13px; color: #444; }
  .detail-value { font-weight: 600; margin-top: 3px; font-size: 14px; }
  .sub { color: #777; font-size: 12px; }
  .right { font-weight: 600; text-align: right; font-size: 14px; }
  .narration-wrapper { display: flex; justify-content: space-between; align-items: center; flex: 1; }
  .narration-text { font-weight: 400; font-size: 13px; text-align: right; max-width: 60%; word-break: break-word; }
  .footer { height: 50px; color: #fff; font-size:12px; display: flex; justify-content: center; align-items: center; position: relative; background: #101010; }
  .footer::before { content: ""; position: absolute; top: -40px; left: 0; width: 100%; height: 80px; background: #101010; border-top: 2px solid #E5B333; border-top-left-radius: 70%; border-top-right-radius: 70%; }
  .footer span { position: relative; z-index: 2; }
</style>
</head>
<body>
<div class="receipt">
  <div class="header">
    <div class="logo"><img src="${logoSrc}" alt="Zidwell Logo"></div>
  </div>
  <div class="content">
    <div class="status-icon">${statusIconSvg}</div>
    <div class="title"><h1>${statusMeta.title}</h1><p>${statusMeta.message}</p></div>
    <div class="divider"><div class="divider-line"></div><div class="dot"></div><div class="dot"></div><div class="dot"></div><div class="divider-line"></div></div>
    <div class="amount"><div class="amount-label">Amount</div><div class="amount-value">${amountInfo.receiptDisplay}</div></div>
    <div class="section-title"><div class="line"></div><span>Transaction Details</span><div class="line"></div></div>
    <div class="detail-row"><div class="left"><div class="icon"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg></div><div class="narration-wrapper"><div><div class="detail-title">Date & Time</div></div><div class="right">${formattedDate}</div></div></div></div>
    ${senderName ? `
    <div class="detail-row"><div class="left"><div class="icon"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/></svg></div><div class="narration-wrapper"><div><div class="detail-title">From</div><div class="detail-value">${escapeHtml(senderName)}</div>${senderEmail ? `<div class="sub">${escapeHtml(senderEmail)}</div>` : ''}${senderBank ? `<div class="sub">${escapeHtml(senderBank)}</div>` : ''}</div>${senderAccount ? `<div class="right">${escapeHtml(senderAccount)}</div>` : ''}</div></div>` : ''}
    ${receiverName ? `
    <div class="detail-row"><div class="left"><div class="icon"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="5" x2="12" y2="19"/><polyline points="19 12 12 19 5 12"/></svg></div><div class="narration-wrapper"><div><div class="detail-title">To</div><div class="detail-value">${escapeHtml(receiverName)}</div>${receiverEmail ? `<div class="sub">${escapeHtml(receiverEmail)}</div>` : ''}${receiverBank ? `<div class="sub">${escapeHtml(receiverBank)}</div>` : ''}</div>${receiverAccount ? `<div class="right">${escapeHtml(receiverAccount)}</div>` : ''}</div></div>` : ''}
    ${narration ? `<div class="detail-row"><div class="left"><div class="icon"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg></div><div class="narration-wrapper"><div><div class="detail-title">Narration</div></div><div class="narration-text">${escapeHtml(narration)}</div></div></div>` : ''}
    ${feeAmount > 0 ? `<div class="detail-row"><div class="left"><div class="icon"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg></div><div class="narration-wrapper"><div><div class="detail-title">Fee</div></div><div class="right">₦${feeAmount.toLocaleString("en-NG", { minimumFractionDigits: 2 })}</div></div></div>` : ''}
    <div class="detail-row detail-row-last"><div class="left"><div class="icon"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg></div><div class="narration-wrapper"><div><div class="detail-title">Transaction ID</div><div class="detail-value">${escapeHtml(transactionIdDisplay)}</div></div></div></div>
  </div>
  <div class="footer"><span>Thank you for using Zidwell.</span></div>
</div>
</body>
</html>`;
}