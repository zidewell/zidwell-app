"use client";

import { Download, Edit, Eye, Loader2, Trash2, CheckCircle, Copy } from "lucide-react"; 
import React, { useEffect, useState } from "react";
import { Button } from "@/app/components/ui/button";
import { Card, CardContent } from "@/app/components/ui/card";
import { Badge } from "@/app/components/ui/badge";
import { InvoicePreview } from "@/app/components/previews/InvoicePreview";
import { useRouter } from "next/navigation";
import { useUserContextData } from "@/app/context/userData";
import Swal from "sweetalert2";
import withReactContent from "sweetalert2-react-content";

import InvoicePDFGenerator from "@/app/components/Invoice-components/InvoicePDFGenerator";

const getBase64Logo = async () => {
  const response = await fetch("/logo.png");
  const blob = await response.blob();

  return await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      resolve(reader.result as string);
    };
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
};

const MySwal = withReactContent(Swal);

type Props = {
  invoices: any[];
  loading: boolean;
  onRefresh?: () => void;
  onDelete?: (invoiceId: string) => Promise<void>;
  onMarkAsPaid?: (invoiceId: string) => Promise<void>;
  onDuplicate?: (invoice: any) => Promise<void>;
};

const InvoiceList: React.FC<Props> = ({ 
  invoices, 
  loading, 
  onRefresh, 
  onDelete,
  onMarkAsPaid,
  onDuplicate 
}) => {
  const statusColors: Record<string, string> = {
    unpaid: "bg-yellow-100 text-yellow-800 dark:bg-yellow-900/30 dark:text-yellow-400",
    draft: "bg-gray-100 text-gray-800 dark:bg-gray-800/50 dark:text-gray-400",
    paid: "bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-400",
    overdue: "bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-400",
    cancelled: "bg-gray-100 text-gray-800 dark:bg-gray-800/50 dark:text-gray-400",
    partially_paid: "bg-blue-100 text-blue-800 dark:bg-blue-900/30 dark:text-blue-400",
  };

  const formatNumber = (value: number) => {
    return new Intl.NumberFormat("en-US", {
      style: "decimal",
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(value);
  };

  const [selectedInvoice, setSelectedInvoice] = useState<any | null>(null);
  // Separate loading states for different actions
  const [markPaidLoadingId, setMarkPaidLoadingId] = useState<string | null>(null);
  const [duplicateLoadingId, setDuplicateLoadingId] = useState<string | null>(null);
  const [deleteLoadingId, setDeleteLoadingId] = useState<string | null>(null);
  const [localInvoices, setLocalInvoices] = useState<any[]>(invoices);
  const { userData } = useUserContextData();
  const router = useRouter();
  const [base64Logo, setBase64Logo] = useState<string | null>(null);
  const [isMounted, setIsMounted] = useState(false);

  useEffect(() => {
    setLocalInvoices(invoices);
  }, [invoices]);

  useEffect(() => {
    setIsMounted(true);
    const loadLogo = async () => {
      const logo = await getBase64Logo();
      setBase64Logo(logo);
    };

    loadLogo();
  }, []);

  const handleMarkAsPaid = async (invoice: any) => {
    const result = await MySwal.fire({
      title: 'Mark as Paid?',
      html: `
        <p>Are you sure you want to mark invoice <strong>${invoice.invoice_id}</strong> as paid?</p>
        <p style="color: #6b7280; font-size: 14px; margin-top: 8px;">This will update the invoice status and create a transaction record.</p>
      `,
      icon: 'question',
      showCancelButton: true,
      confirmButtonColor: 'var(--color-accent-yellow)',
      cancelButtonColor: '#6b7280',
      confirmButtonText: 'Yes, mark as paid',
      cancelButtonText: 'Cancel',
      background: 'var(--bg-primary)',
      color: 'var(--text-primary)',
      customClass: {
        popup: 'squircle-lg',
      },
    });

    if (result.isConfirmed) {
      try {
        // Set only the mark paid loading state for this invoice
        setMarkPaidLoadingId(invoice.id);

        if (onMarkAsPaid) {
          await onMarkAsPaid(invoice.id);
        }

        // Update local state
        setLocalInvoices((prev) => 
          prev.map((inv) => 
            inv.id === invoice.id 
              ? { ...inv, status: 'paid', paid_amount: inv.total_amount }
              : inv
          )
        );

        await MySwal.fire({
          title: 'Success!',
          text: `Invoice ${invoice.invoice_id} has been marked as paid. A transaction record has been created.`,
          icon: 'success',
          confirmButtonColor: 'var(--color-accent-yellow)',
          background: 'var(--bg-primary)',
          color: 'var(--text-primary)',
          customClass: {
            popup: 'squircle-lg',
          },
        });
        
        if (onRefresh) {
          onRefresh();
        }
      } catch (error) {
        console.error('Mark as paid error:', error);
        await MySwal.fire({
          title: 'Error!',
          text: error instanceof Error ? error.message : 'Failed to mark invoice as paid. Please try again.',
          icon: 'error',
          confirmButtonColor: 'var(--color-accent-yellow)',
          background: 'var(--bg-primary)',
          color: 'var(--text-primary)',
          customClass: {
            popup: 'squircle-lg',
          },
        });
      } finally {
        setMarkPaidLoadingId(null);
      }
    }
  };

  const handleDuplicateInvoice = async (invoice: any) => {
    const result = await MySwal.fire({
      title: 'Duplicate Invoice?',
      html: `
        <p>This will create a new draft invoice with the same details as <strong>${invoice.invoice_id}</strong>.</p>
        <p style="color: #6b7280; font-size: 14px; margin-top: 8px;">You can edit the draft before sending.</p>
      `,
      icon: 'question',
      showCancelButton: true,
      confirmButtonColor: 'var(--color-accent-yellow)',
      cancelButtonColor: '#6b7280',
      confirmButtonText: 'Yes, duplicate',
      cancelButtonText: 'Cancel',
      background: 'var(--bg-primary)',
      color: 'var(--text-primary)',
      customClass: {
        popup: 'squircle-lg',
      },
    });

    if (result.isConfirmed) {
      try {
        // Set only the duplicate loading state for this invoice
        setDuplicateLoadingId(invoice.id);

        if (onDuplicate) {
          await onDuplicate(invoice);
        }

        await MySwal.fire({
          title: 'Success!',
          text: `Invoice ${invoice.invoice_id} has been duplicated. You can find it in your drafts.`,
          icon: 'success',
          confirmButtonColor: 'var(--color-accent-yellow)',
          background: 'var(--bg-primary)',
          color: 'var(--text-primary)',
          customClass: {
            popup: 'squircle-lg',
          },
        });
        
        if (onRefresh) {
          onRefresh();
        }
      } catch (error) {
        console.error('Duplicate error:', error);
        await MySwal.fire({
          title: 'Error!',
          text: error instanceof Error ? error.message : 'Failed to duplicate invoice. Please try again.',
          icon: 'error',
          confirmButtonColor: 'var(--color-accent-yellow)',
          background: 'var(--bg-primary)',
          color: 'var(--text-primary)',
          customClass: {
            popup: 'squircle-lg',
          },
        });
      } finally {
        setDuplicateLoadingId(null);
      }
    }
  };

  const handleDeleteInvoice = async (invoice: any) => {
    const result = await MySwal.fire({
      title: 'Delete Invoice',
      html: `
        <p>Are you sure you want to delete invoice <strong>${invoice.invoice_id}</strong>?</p>
        <p style="color: #ef4444; font-size: 14px; margin-top: 8px;">This action cannot be undone.</p>
      `,
      icon: 'warning',
      showCancelButton: true,
      confirmButtonColor: '#ef4444',
      cancelButtonColor: '#6b7280',
      confirmButtonText: 'Yes, delete it',
      cancelButtonText: 'Cancel',
      background: 'var(--bg-primary)',
      color: 'var(--text-primary)',
      customClass: {
        popup: 'squircle-lg',
      },
    });

    if (result.isConfirmed) {
      try {
        setDeleteLoadingId(invoice.id);

        if (onDelete) {
          await onDelete(invoice.id);
        }

        setLocalInvoices((prev) => prev.filter((inv) => inv.id !== invoice.id));

        await MySwal.fire({
          title: 'Deleted!',
          text: `Invoice ${invoice.invoice_id} has been deleted.`,
          icon: 'success',
          confirmButtonColor: 'var(--color-accent-yellow)',
          background: 'var(--bg-primary)',
          color: 'var(--text-primary)',
          customClass: {
            popup: 'squircle-lg',
          },
        });
        
        if (onRefresh) {
          onRefresh();
        }
      } catch (error) {
        console.error('Delete error:', error);
        await MySwal.fire({
          title: 'Error!',
          text: error instanceof Error ? error.message : 'Failed to delete invoice. Please try again.',
          icon: 'error',
          confirmButtonColor: 'var(--color-accent-yellow)',
          background: 'var(--bg-primary)',
          color: 'var(--text-primary)',
          customClass: {
            popup: 'squircle-lg',
          },
        });
      } finally {
        setDeleteLoadingId(null);
      }
    }
  };

  const transformInvoiceForPreview = (invoice: any) => {
    let invoiceItems: any[] = [];
    try {
      if (Array.isArray(invoice.invoice_items)) {
        invoiceItems = invoice.invoice_items;
      } else if (typeof invoice.invoice_items === "string") {
        invoiceItems = JSON.parse(invoice.invoice_items);
      }
    } catch (err) {
      invoiceItems = [];
    }

    const items = (invoiceItems || []).map((item: any, index: number) => ({
      id: item.id || `item-${index}-${Math.random()}`,
      description:
        item.item_description || item.description || "Item description",
      quantity: Number(item.quantity) || 1,
      unitPrice: Number(item.unit_price || item.unitPrice || 0),
      total: Number(
        item.total_amount ||
          item.total ||
          (Number(item.quantity) || 1) *
            (Number(item.unit_price || item.unitPrice) || 0),
      ),
    }));

    const subtotal =
      invoice.subtotal ||
      items.reduce((sum: number, item: any) => sum + (item.total || 0), 0);

    const total = invoice.total_amount || subtotal + (invoice.fee_amount || 0);

    return {
      id: invoice.id || `invoice-${Math.random()}`,
      invoiceNumber: invoice.invoice_id || "N/A",
      businessName: invoice.business_name || "Business Name",
      businessLogo: invoice.business_logo || "",
      fromName: invoice.from_name || invoice.business_name || "",
      fromEmail: invoice.from_email || "",
      fromPhone: invoice.initiator_phone || "",
      clientName: invoice.client_name || "",
      clientEmail: invoice.client_email || "",
      clientPhone: invoice.client_phone || "",
      billTo: invoice.bill_to || "",
      items: items,
      subtotal: subtotal || 0,
      tax: 0,
      total: total || 0,
      allowMultiplePayments: invoice.allow_multiple_payments || false,
      targetQuantity: invoice.target_quantity || 0,
      targetAmount: invoice.total_amount || total || 0,
      paidQuantity: invoice.paid_quantity || 0,
      paidAmount: invoice.paid_amount || 0,
      createdAt: invoice.created_at || new Date().toISOString(),
      status: invoice.status || "unpaid",
      redirectUrl: invoice.redirect_url || "",
    };
  };

  if (!isMounted) {
    return null;
  }

  if (localInvoices.length === 0 && !loading) {
    return (
      <div className="flex items-center justify-center text-semibold text-(--text-secondary)">
        No invoices records
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {localInvoices?.map((invoice) => {
        const invoiceItems = Array.isArray(invoice.invoice_items)
          ? invoice.invoice_items
          : [];

        const totalAmount =
          invoice.total_amount ||
          invoiceItems.reduce(
            (sum: number, item: any) =>
              sum +
              (item.quantity || 0) * (item.unit_price || item.unitPrice || 0),
            0,
          );

        // Check which loading state is active for this invoice
        const isMarkPaidLoading = markPaidLoadingId === invoice.id;
        const isDuplicateLoading = duplicateLoadingId === invoice.id;
        const isDeleteLoading = deleteLoadingId === invoice.id;
        const isAnyLoading = isMarkPaidLoading || isDuplicateLoading || isDeleteLoading;

        return (
          <Card
            key={invoice.id}
            className="hover:shadow-md transition-shadow bg-(--bg-primary) border border-(--border-color) squircle-lg"
          >
            <CardContent className="p-4 sm:p-6">
              <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
                <div className="flex-1">
                  <div className="flex flex-wrap items-center gap-3 mb-2">
                    <h3 className="font-semibold text-lg text-(--text-primary)">
                      {invoice.invoice_id}
                    </h3>
                    <Badge
                      className={
                        statusColors[invoice.status] ||
                        "bg-gray-100 text-gray-800 dark:bg-gray-800/50 dark:text-gray-400"
                      }
                    >
                      {invoice.status?.toUpperCase()}
                    </Badge>
                  </div>
                  <p className="text-(--text-primary) font-medium mb-1">
                    {invoice.client_name || invoice.bill_to || "No client name"}
                  </p>
                  <p className="text-(--text-secondary) mb-2">
                    {invoice.client_email}
                  </p>

                  <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-(--text-secondary)">
                    <span>
                      Date: {new Date(invoice.issue_date).toLocaleDateString()}
                    </span>
                    <span className="font-semibold text-(--text-primary)">
                      ₦{formatNumber(totalAmount)}
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap gap-2 justify-start sm:justify-end">
                  {invoice.status === "draft" && (
                    <Button
                      onClick={() => {
                        router.push(
                          `/dashboard/services/create-invoice/create?draftId=${invoice.id}`,
                        );
                      }}
                      variant="outline"
                      size="sm"
                      disabled={isAnyLoading}
                      className="bg-blue-50 text-blue-700 hover:bg-blue-100 border-blue-200 dark:bg-blue-900/20 dark:text-blue-400 dark:hover:bg-blue-900/30 dark:border-blue-800"
                    >
                      <Eye className="w-4 h-4 mr-1" />
                      View Draft
                    </Button>
                  )}

                  {(invoice.status === "unpaid" || invoice.status === "partially_paid") && (
                    <Button
                      onClick={() => handleMarkAsPaid(invoice)}
                      variant="outline"
                      size="sm"
                      disabled={isAnyLoading}
                      className="bg-green-50 text-green-700 hover:bg-green-100 border-green-200 dark:bg-green-900/20 dark:text-green-400 dark:hover:bg-green-900/30 dark:border-green-800"
                    >
                      {isMarkPaidLoading ? (
                        <Loader2 className="w-4 h-4 animate-spin mr-1" />
                      ) : (
                        <CheckCircle className="w-4 h-4 mr-1" />
                      )}
                      Mark Paid
                    </Button>
                  )}

                  {invoice.status !== "draft" && (
                    <Button
                      onClick={() => handleDuplicateInvoice(invoice)}
                      variant="outline"
                      size="sm"
                      disabled={isAnyLoading}
                      className="border-purple-200 text-purple-700 hover:bg-purple-50 hover:border-purple-300 dark:border-purple-800/50 dark:text-purple-400 dark:hover:bg-purple-900/20 dark:hover:border-purple-700"
                    >
                      {isDuplicateLoading ? (
                        <Loader2 className="w-4 h-4 animate-spin mr-1" />
                      ) : (
                        <Copy className="w-4 h-4 mr-1" />
                      )}
                      Duplicate
                    </Button>
                  )}

                  <Button
                    onClick={() =>
                      setSelectedInvoice(transformInvoiceForPreview(invoice))
                    }
                    variant="outline"
                    size="sm"
                    disabled={isAnyLoading}
                    className="border-(--border-color) text-(--text-primary) hover:bg-(--bg-secondary)"
                  >
                    <Eye className="w-4 h-4 mr-1" />
                    View
                  </Button>

                  <Button
                    onClick={() =>
                      router.push(
                        `/dashboard/services/create-invoice/invoice/edit/${invoice.id}`,
                      )
                    }
                    variant="outline"
                    size="sm"
                    disabled={
                      invoice.status === "paid" || 
                      invoice.status === "draft" ||
                      isAnyLoading
                    }
                    className="border-(--border-color) text-(--text-primary) hover:bg-(--bg-secondary)"
                  >
                    <Edit className="w-4 h-4 mr-1" />
                    Edit
                  </Button>

                  <InvoicePDFGenerator
                    invoice={{
                      invoice_id: invoice.invoice_id,
                      business_name: invoice.business_name,
                      business_logo: invoice.business_logo,
                       initiator_phone: invoice.initiator_phone,
                      bill_to: invoice.bill_to, 
                      client_name: invoice.client_name,
                      client_email: invoice.client_email,
                      client_phone: invoice.client_phone,
                      from_email: invoice.from_email,
                      from_name: invoice.from_name, 
                      issue_date: invoice.issue_date,
                      due_date: invoice.due_date,
                      status: invoice.status,
                      payment_type: invoice.payment_type,
                      fee_option: invoice.fee_option,
                      subtotal: invoice.subtotal,
                      fee_amount: invoice.fee_amount,
                      total_amount: invoice.total_amount,
                      paid_amount: invoice.paid_amount,
                      paid_quantity: invoice.paid_quantity,
                      target_quantity: invoice.target_quantity,
                      allow_multiple_payments: invoice.allow_multiple_payments,
                      message: invoice.message,
                      customer_note: invoice.customer_note,
                      invoice_items: invoice.invoice_items,
                      initiator_account_name: invoice.initiator_account_name,
                      initiator_account_number: invoice.initiator_account_number,
                      initiator_bank_name: invoice.initiator_bank_name,
                      verification_code: invoice.verification_code,
                    }}
                    buttonText="PDF"
                    buttonVariant="outline"
                    buttonSize="sm"
                    className="border-(--border-color) text-(--text-primary) hover:bg-(--bg-secondary)"
                    // disabled={isAnyLoading}
                  />

                  <Button
                    onClick={() => handleDeleteInvoice(invoice)}
                    variant="outline"
                    size="sm"
                    disabled={isAnyLoading || invoice.status === "paid"}
                    className={`
                      border-red-200 text-red-600 hover:bg-red-50 hover:border-red-300
                      dark:border-red-800/50 dark:text-red-400 dark:hover:bg-red-900/20 dark:hover:border-red-700
                      disabled:opacity-50 disabled:cursor-not-allowed
                      transition-all duration-200
                    `}
                  >
                    {isDeleteLoading ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Trash2 className="w-4 h-4" />
                    )}
                  </Button>
                </div>
              </div>
            </CardContent>
          </Card>
        );
      })}

      {selectedInvoice && (
        <div className="fixed inset-0 bg-black/50 dark:bg-black/70 flex items-center justify-center z-50 p-4">
          <div className="bg-(--bg-primary) rounded-lg max-w-4xl w-full max-h-[90vh] overflow-auto squircle-lg shadow-pop">
            <div className="sticky top-0 bg-(--bg-primary) border-b border-(--border-color) p-4 flex justify-between items-center">
              <h3 className="text-lg font-semibold text-(--text-primary)">
                Invoice Preview
              </h3>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setSelectedInvoice(null)}
                className="border-(--border-color) text-(--text-secondary) hover:bg-(--bg-secondary)"
              >
                Close
              </Button>
            </div>
            <InvoicePreview invoice={selectedInvoice} />
          </div>
        </div>
      )}
    </div>
  );
};

export default InvoiceList;