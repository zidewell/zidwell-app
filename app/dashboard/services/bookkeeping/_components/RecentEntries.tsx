"use client";
import { format, parseISO } from "date-fns";
import {
  Trash2,
  Wallet as WalletIcon,
  Edit2,
  ChevronDown,
} from "lucide-react";
import { toast } from "./toast";
import { cn } from "@/lib/utils";
import { Button } from "@/app/components/ui/button";
import { useJournal } from "@/app/context/JournalContext";
import { useState, useMemo } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/app/components/ui/dialog";
import Swal from "sweetalert2";

interface RecentEntriesProps {
  limit?: number;
}

const currencyFormatter = new Intl.NumberFormat("en-NG", {
  style: "currency",
  currency: "NGN",
  minimumFractionDigits: 0,
});

// Map transaction types to display names (fallback when category is missing)
const getDisplayCategoryNameFromType = (
  walletTransactionType: string | undefined,
  entryType: string,
): string => {
  const type = walletTransactionType?.toLowerCase() || "";

  // Income types
  if (entryType === "income") {
    if (type === "salary") return "Salary";
    if (type === "referral" || type === "referral_reward") return "Referral Bonus";
    if (type === "refund" || type === "reversal") return "Refund";
    if (type === "cashback") return "Cashback";
    if (type === "deposit" || type === "virtual_account_deposit" || type === "card_deposit") return "Bank Deposit";
    if (type === "p2p_received") return "P2P Transfer Received";
    return "Income";
  }

  // Expense/Outflow types
  if (type === "withdrawal") return "Withdrawal";
  if (type === "transfer") return "Transfer";
  if (type === "p2p_transfer") return "Transfer";
  if (type === "debit") return "Debit";
  if (type === "airtime") return "Data & Airtime";
  if (type === "data") return "Data & Airtime";
  if (type === "electricity") return "Utilities";
  if (type === "cable") return "Utilities";
  if (type === "bill_payment") return "Bills";
  if (type === "purchase") return "Shopping";
  if (type === "subscription") return "Subscriptions";
  if (type === "fee" || type === "charge") return "Fees & Charges";

  return "Expense";
};

// Get fallback emoji icon as string
const getFallbackEmojiIcon = (walletTransactionType: string | undefined, entryType: string): string => {
  const type = walletTransactionType?.toLowerCase() || "";

  if (entryType === "income") {
    if (type === "salary") return "💼";
    if (type === "referral" || type === "referral_reward") return "🎁";
    if (type === "refund" || type === "reversal") return "↩️";
    if (type === "deposit" || type === "virtual_account_deposit" || type === "card_deposit") return "💰";
    return "📥";
  }

  if (type === "withdrawal") return "🏧";
  if (type === "transfer" || type === "p2p_transfer") return "💸";
  if (type === "debit") return "💳";
  if (type === "airtime") return "📱";
  if (type === "data") return "📶";
  if (type === "electricity") return "⚡";
  if (type === "cable") return "📺";
  if (type === "bill_payment") return "🏠";
  if (type === "purchase") return "🛍️";
  if (type === "subscription") return "💳";
  if (type === "fee" || type === "charge") return "⚠️";

  return "📦";
};

// Get icon color based on transaction type
const getIconColor = (type: string) => {
  if (type === "income") return "var(--color-lemon-green)";
  return "var(--destructive)";
};

export function RecentEntries({ limit }: RecentEntriesProps) {
  const {
    unifiedEntries,
    categories,
    deleteEntry,
    updateEntry,
    updateWalletEntry,
  } = useJournal();
  const [editingEntry, setEditingEntry] = useState<any>(null);
  const [selectedCategory, setSelectedCategory] = useState("");
  const [showEditDialog, setShowEditDialog] = useState(false);
  const [visibleCount, setVisibleCount] = useState(limit || 5);
  const [busyEntryId, setBusyEntryId] = useState<string | null>(null);

  // Create maps for quick lookup
  const categoryMap = useMemo(() => {
    const byName = new Map();
    const byId = new Map();
    categories.forEach(cat => {
      byName.set(cat.name.toLowerCase(), cat);
      byId.set(cat.id, cat);
    });
    return { byName, byId };
  }, [categories]);

  const editableCategories = useMemo(() => {
    if (!editingEntry) return [];
    return categories.filter(
      (cat) => cat.type === editingEntry.type || cat.type === "both",
    );
  }, [categories, editingEntry]);

  // Get visible entries based on count
  const visibleEntries = useMemo(
    () => unifiedEntries.slice(0, visibleCount),
    [unifiedEntries, visibleCount],
  );
  const hasMore = visibleCount < unifiedEntries.length;

  const formatCurrency = (value: number) => currencyFormatter.format(value);

  const handleDelete = async (entry: any) => {
    if (busyEntryId) return;
    const result = await Swal.fire({
      title: "Are you sure?",
      html: `You are about to remove this transaction:<br/><strong>${getDisplayText(entry)}</strong><br/>Amount: ${formatCurrency(entry.amount)}`,
      icon: "warning",
      showCancelButton: true,
      confirmButtonColor: "var(--destructive)",
      cancelButtonColor: "var(--text-secondary)",
      confirmButtonText: "Yes, remove it",
      cancelButtonText: "Cancel",
      background: "var(--bg-primary)",
      color: "var(--text-primary)",
      customClass: { popup: "squircle-lg" },
    });

    if (!result.isConfirmed) return;

    setBusyEntryId(entry.id);
    try {
      const outcome = await deleteEntry(entry.id);
      toast.success(
        outcome === "hidden"
          ? "Transaction hidden from your journal"
          : "Transaction deleted successfully",
      );
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Could not remove transaction",
      );
    } finally {
      setBusyEntryId(null);
    }
  };

  const handleEditCategory = (entry: any) => {
    setEditingEntry(entry);
    setSelectedCategory(entry.categoryId);
    setShowEditDialog(true);
  };

  const handleUpdateCategory = async () => {
    if (!editingEntry || !selectedCategory || busyEntryId) return;

    const previousCategory = editingEntry.categoryId;
    if (selectedCategory === previousCategory) {
      setShowEditDialog(false);
      setEditingEntry(null);
      toast.info("Category unchanged");
      return;
    }

    setBusyEntryId(editingEntry.id);
    try {
      if (editingEntry.source === "wallet") {
        await updateWalletEntry(
          editingEntry.originalTransactionId,
          selectedCategory,
        );
      } else {
        await updateEntry(editingEntry.id, { categoryId: selectedCategory });
      }
      toast.success("Transaction category updated");
      setShowEditDialog(false);
      setEditingEntry(null);
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Could not update category",
      );
    } finally {
      setBusyEntryId(null);
    }
  };

  const handleLoadMore = () => {
    setVisibleCount((prev) => prev + 10);
  };

  // Get the primary display text - prioritize narration/description
  const getDisplayText = (entry: any) => {
    if (entry.note) return entry.note;
    if (entry.transactionDescription) return entry.transactionDescription;
    return entry.type === "income" ? "Income" : "Expense";
  };

  // Get category name - with proper fallback
  const getCategoryName = (entry: any) => {
    // Priority 1: Use categoryName from entry (from transactions.category)
    if (entry.categoryName && typeof entry.categoryName === 'string' && entry.categoryName.trim()) {
      const catName = entry.categoryName.trim();
      // Try to find matching category in journal_categories for exact display
      const matched = categoryMap.byName.get(catName.toLowerCase());
      if (matched && matched.name) {
        return matched.name;
      }
      return catName;
    }
    
    // Priority 2: Try to get from categoryId
    if (entry.categoryId) {
      const matched = categoryMap.byId.get(entry.categoryId);
      if (matched && matched.name) {
        return matched.name;
      }
    }
    
    // Fallback: use transaction type logic
    return getDisplayCategoryNameFromType(entry.walletTransactionType, entry.type);
  };

  // Get category icon - based on category name or type
  const getCategoryIconValue = (entry: any): string => {
    // Priority 1: Use categoryName to find icon from journal_categories
    if (entry.categoryName && typeof entry.categoryName === 'string' && entry.categoryName.trim()) {
      const categoryName = entry.categoryName.trim();
      const matched = categoryMap.byName.get(categoryName.toLowerCase());
      if (matched && matched.icon) {
        return matched.icon;
      }
    }
    
    // Priority 2: Try to get icon from categoryId
    if (entry.categoryId) {
      const matched = categoryMap.byId.get(entry.categoryId);
      if (matched && matched.icon) {
        return matched.icon;
      }
    }
    
    // Fallback: use transaction type emoji icon
    return getFallbackEmojiIcon(entry.walletTransactionType, entry.type);
  };

  if (unifiedEntries.length === 0) {
    return (
      <div className="p-8 text-center rounded-2xl border border-(--border-color) bg-(--bg-primary)">
        <WalletIcon className="w-10 h-10 mx-auto mb-3 text-(--text-secondary) opacity-60" />
        <p className="font-medium text-(--text-primary)">No transactions yet</p>
        <p className="text-sm text-(--text-secondary) mt-1">
          Add an entry manually or make a wallet transaction to see it here.
        </p>
      </div>
    );
  }

  return (
    <>
      <div className="space-y-3">
        {visibleEntries.map((entry) => {
          const isWalletEntry = entry.source === "wallet";
          const displayText = getDisplayText(entry);
          const categoryName = getCategoryName(entry);
          const categoryIcon = getCategoryIconValue(entry);
          const iconColor = getIconColor(entry.type);

          return (
            <div
              key={entry.id}
              className="flex flex-col sm:flex-row sm:items-center gap-3 p-4 rounded-xl border shadow-soft hover:shadow-pop transition-all bg-(--bg-primary) border-(--border-color) squircle-lg"
            >
              {/* Icon - Left side */}
              <div
                className="shrink-0 w-10 h-10 rounded-xl flex items-center justify-center self-start sm:self-center"
                style={{ backgroundColor: `${iconColor}10` }}
              >
                <span className="text-xl" style={{ color: iconColor }}>
                  {categoryIcon}
                </span>
              </div>

              {/* Content - Middle */}
              <div className="flex-1 min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  {/* Category Name Badge */}
                  <span className="text-xs px-2 py-0.5 rounded-full bg-(--bg-secondary) text-(--text-secondary) font-medium">
                    {categoryName}
                  </span>
                  
                  {/* Auto-synced Badge */}
                  {isWalletEntry && (
                    <span className="text-xs px-1.5 py-0.5 rounded-full bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400 flex items-center gap-1">
                      <WalletIcon className="h-3 w-3" />
                      Auto-synced
                    </span>
                  )}
                </div>
                
                {/* Transaction Description/Narration */}
                <p className="text-sm font-medium text-(--text-primary) mt-1 line-clamp-2">
                  {displayText}
                </p>
                
                {/* Date and Additional Info */}
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs mt-1 text-(--text-secondary)">
                  <span>{format(parseISO(entry.date), "MMM d, yyyy")}</span>
                  {isWalletEntry && entry.walletTransactionType && (
                    <span className="opacity-70 capitalize">
                      • {entry.walletTransactionType.replace(/_/g, " ")}
                    </span>
                  )}
                  {entry.reference && (
                    <span className="opacity-70 font-mono">
                      • Ref: {entry.reference.slice(0, 8)}...
                    </span>
                  )}
                </div>
              </div>

              {/* Amount - Right side */}
              <div className="flex items-center justify-between sm:justify-end gap-4 mt-2 sm:mt-0">
                <p
                  className={cn("font-semibold tabular-nums text-base sm:text-lg")}
                  style={{
                    color: entry.type === "income"
                      ? "var(--color-lemon-green)"
                      : "var(--destructive)",
                  }}
                >
                  {entry.type === "income" ? "+" : "-"}
                  {formatCurrency(entry.amount)}
                </p>

                {/* Action Buttons */}
                <div className="flex gap-1">
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-9 w-9 text-(--color-accent-yellow) hover:bg-(--bg-secondary)"
                    onClick={() => handleEditCategory(entry)}
                    disabled={busyEntryId === entry.id}
                    aria-label={`Change category for ${getDisplayText(entry)}`}
                    title="Change category"
                  >
                    <Edit2 className="h-4 w-4" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-9 w-9 text-destructive hover:bg-(--bg-secondary)"
                    onClick={() => handleDelete(entry)}
                    disabled={busyEntryId === entry.id}
                    aria-label={`Remove ${getDisplayText(entry)}`}
                    title={entry.source === "wallet" ? "Hide from journal" : "Delete entry"}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              </div>
            </div>
          );
        })}

        {/* Load More Button */}
        {hasMore && (
          <div className="text-center flex flex-col items-center justify-center pt-4">
            <button
              onClick={handleLoadMore}
              className="px-6 sm:px-8 py-2 font-medium rounded-md transition-colors text-sm flex items-center gap-2 bg-(--bg-secondary) text-(--color-accent-yellow) border border-(--border-color) squircle-md hover:bg-(--bg-secondary)/80"
            >
              Load more ({Math.min(10, unifiedEntries.length - visibleCount)})
              <ChevronDown className="w-4 h-4" />
            </button>
            <p className="text-xs mt-2 text-(--text-secondary)">
              Showing {visibleCount} of {unifiedEntries.length} entries
            </p>
          </div>
        )}

        {!hasMore && unifiedEntries.length > (limit || 5) && (
          <div className="text-center pt-4">
            <p className="text-xs text-(--text-secondary)">
              All {unifiedEntries.length} entries loaded
            </p>
          </div>
        )}
      </div>

      {/* Edit Category Dialog */}
      <Dialog open={showEditDialog} onOpenChange={setShowEditDialog}>
        <DialogContent className="sm:max-w-lg w-[95%] sm:w-full max-h-[90vh] overflow-y-auto bg-(--bg-primary) border border-(--border-color) shadow-soft squircle-lg">
          <DialogHeader>
            <DialogTitle
              className="text-xl text-(--text-primary)"
              style={{ fontFamily: "'Playfair Display', Georgia, serif" }}
            >
              Edit Category
            </DialogTitle>
          </DialogHeader>

          {editingEntry && (
            <div className="space-y-5 mt-4">
              <div className="p-4 rounded-xl bg-(--bg-secondary) squircle-md">
                <p className="text-sm text-(--text-secondary)">Transaction</p>
                <p className="font-medium text-(--text-primary) text-sm sm:text-base line-clamp-2">
                  {getDisplayText(editingEntry)}
                </p>
                <p
                  className="text-lg sm:text-xl font-semibold mt-1"
                  style={{
                    color: editingEntry.type === "income"
                      ? "var(--color-lemon-green)"
                      : "var(--destructive)",
                  }}
                >
                  {editingEntry.type === "income" ? "+" : "-"}
                  {formatCurrency(editingEntry.amount)}
                </p>
              </div>

              <div className="space-y-2">
                <label className="text-sm font-medium text-(--text-secondary)">
                  Select Category
                </label>
                <div className="grid grid-cols-2 xs:grid-cols-3 sm:grid-cols-4 gap-2 max-h-48 overflow-y-auto pr-1">
                  {editableCategories.map((cat) => (
                      <button
                        key={cat.id}
                        type="button"
                        onClick={() => setSelectedCategory(cat.id)}
                        className={cn(
                          "flex flex-col items-center gap-1.5 p-3 rounded-xl border transition-all text-center",
                          selectedCategory === cat.id
                            ? "border-(--color-accent-yellow) bg-(--color-accent-yellow)/10"
                            : "border-(--border-color) hover:border-(--color-accent-yellow)/50"
                        )}
                      >
                        <span className="text-2xl">{cat.icon}</span>
                        <span className="text-xs font-medium truncate w-full text-(--text-primary)">
                          {cat.name}
                        </span>
                      </button>
                    ))}
                </div>
              </div>

              <Button
                onClick={handleUpdateCategory}
                disabled={!selectedCategory || !!busyEntryId}
                className="w-full font-semibold h-12 bg-(--color-accent-yellow) text-(--color-ink) hover:bg-(--color-accent-yellow)/90 squircle-md disabled:opacity-60"
              >
                {busyEntryId ? "Updating..." : "Update Category"}
              </Button>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}