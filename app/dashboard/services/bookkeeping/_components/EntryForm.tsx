"use client";
import { useState, useEffect, useMemo } from "react";
import { toast } from "./toast";
import { format, parseISO } from "date-fns";
import { Calendar as CalendarIcon, Plus, X, Star, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/app/components/ui/button";
import { Calendar } from "@/app/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/app/components/ui/popover";
import { Input } from "@/app/components/ui/input";
import { Textarea } from "@/app/components/ui/textarea";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/app/components/ui/dialog";
import { useJournal } from "@/app/context/JournalContext";
import { EntryType } from "@/app/dashboard/services/bookkeeping/_components/types";
import { IconPicker } from "@/app/dashboard/services/bookkeeping/_components/IconPicker";

interface EditableEntry {
  id: string;
  date: string;
  type: EntryType;
  amount: number;
  categoryId: string;
  note?: string;
}

interface EntryFormProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  defaultType?: EntryType;
  editEntry?: EditableEntry | null;
}

const errorMessage = (error: unknown, fallback: string) =>
  error instanceof Error ? error.message || fallback : fallback;

export function EntryForm({
  open,
  onOpenChange,
  defaultType = "expense",
  editEntry,
}: EntryFormProps) {
  const { categories, addEntry, updateEntry, activeJournalType, addCategory } =
    useJournal();
  const [date, setDate] = useState<Date>(new Date());
  const [type, setType] = useState<EntryType>(defaultType);
  const [amount, setAmount] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [note, setNote] = useState("");
  const [showNewCategory, setShowNewCategory] = useState(false);
  const [newCategoryName, setNewCategoryName] = useState("");
  const [newCategoryIcon, setNewCategoryIcon] = useState("📦");
  const [isAddingCategory, setIsAddingCategory] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [showErrors, setShowErrors] = useState(false);

  const isEditing = !!editEntry;

  // Populate form when editing; reset when opening for a new entry.
  useEffect(() => {
    if (editEntry) {
      setDate(parseISO(editEntry.date));
      setType(editEntry.type);
      setAmount(editEntry.amount.toString());
      setCategoryId(editEntry.categoryId);
      setNote(editEntry.note || "");
    } else {
      setAmount("");
      setCategoryId("");
      setNote("");
      setDate(new Date());
      setType(defaultType);
    }
    setShowErrors(false);
    setShowNewCategory(false);
    setNewCategoryName("");
    setNewCategoryIcon("📦");
  }, [editEntry, defaultType, open]);

  const resetForm = () => {
    setAmount("");
    setCategoryId("");
    setNote("");
    setDate(new Date());
    setShowNewCategory(false);
    setNewCategoryName("");
    setNewCategoryIcon("📦");
    setShowErrors(false);
  };

  // Favourite categories first, filtered by the selected entry type.
  const sortedCategories = useMemo(() => {
    return categories
      .filter((cat) => cat.type === type || cat.type === "both")
      .sort((a, b) => {
        if (a.isFavorite && !b.isFavorite) return -1;
        if (!a.isFavorite && b.isFavorite) return 1;
        if (a.isFavorite && b.isFavorite) {
          return (a.favoriteOrder ?? 0) - (b.favoriteOrder ?? 0);
        }
        return a.name.localeCompare(b.name);
      });
  }, [categories, type]);

  const parsedAmount = Number(amount);
  const amountInvalid = !amount || !Number.isFinite(parsedAmount) || parsedAmount <= 0;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSaving) return;

    if (amountInvalid || !categoryId) {
      setShowErrors(true);
      toast.error("Enter a valid amount and select a category");
      return;
    }

    const payload = {
      date: date.toISOString(),
      type,
      amount: parsedAmount,
      categoryId,
      note: note.trim() || undefined,
    };

    setIsSaving(true);
    try {
      if (isEditing && editEntry) {
        await updateEntry(editEntry.id, payload);
        toast.success("Entry updated successfully");
      } else {
        await addEntry({ ...payload, journalType: activeJournalType });
        toast.success(
          `${type === "income" ? "Income" : "Expense"} entry added successfully`,
        );
      }
      resetForm();
      onOpenChange(false);
    } catch (error) {
      toast.error(errorMessage(error, "Could not save entry"));
    } finally {
      setIsSaving(false);
    }
  };

  const handleAddCategory = async () => {
    if (!newCategoryName.trim() || isAddingCategory) return;
    const name = newCategoryName.trim();

    if (categories.some((cat) => cat.name.toLowerCase() === name.toLowerCase())) {
      toast.error(`A category named "${name}" already exists`);
      return;
    }

    setIsAddingCategory(true);
    try {
      const newCat = await addCategory({
        name,
        icon: newCategoryIcon,
        type,
      });
      setCategoryId(newCat.id);
      setNewCategoryName("");
      setNewCategoryIcon("📦");
      setShowNewCategory(false);
      toast.success(`Category "${name}" added and selected`);
    } catch (error) {
      toast.error(errorMessage(error, "Could not add category"));
    } finally {
      setIsAddingCategory(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl md:max-w-3xl lg:max-w-4xl w-[95vw] max-h-[90vh] overflow-y-auto bg-(--bg-primary) border border-(--border-color) shadow-soft squircle-lg p-4 sm:p-6 md:p-8">
        <DialogHeader>
          <DialogTitle
            className="text-xl md:text-2xl lg:text-3xl text-(--text-primary)"
            style={{ fontFamily: "'Playfair Display', Georgia, serif" }}
          >
            {isEditing ? "Edit" : "Add"}{" "}
            {type === "income" ? "Income" : "Expense"}
          </DialogTitle>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-5 md:space-y-6 mt-4">
          {/* Entry Type Toggle - Larger on mobile */}
          <div className="flex gap-2 p-1 rounded-xl bg-(--bg-secondary)" role="group" aria-label="Entry type">
            <button
              type="button"
              onClick={() => {
                setType("income");
                setCategoryId("");
              }}
              aria-pressed={type === "income"}
              className={cn(
                "flex-1 py-3 md:py-3.5 rounded-lg font-medium text-sm md:text-base transition-all",
                type === "income" ? "shadow-soft" : "",
              )}
              style={{
                backgroundColor:
                  type === "income"
                    ? "var(--color-accent-yellow)"
                    : "transparent",
                color:
                  type === "income"
                    ? "var(--color-ink)"
                    : "var(--text-secondary)",
              }}
            >
              Income
            </button>
            <button
              type="button"
              onClick={() => {
                setType("expense");
                setCategoryId("");
              }}
              aria-pressed={type === "expense"}
              className={cn(
                "flex-1 py-3 md:py-3.5 rounded-lg font-medium text-sm md:text-base transition-all",
                type === "expense" ? "shadow-soft" : "",
              )}
              style={{
                backgroundColor:
                  type === "expense" ? "var(--destructive)" : "transparent",
                color:
                  type === "expense"
                    ? "var(--color-white)"
                    : "var(--text-secondary)",
              }}
            >
              Expense
            </button>
          </div>

          {/* Two-column layout for larger screens */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-5 md:gap-6">
            {/* Date Picker */}
            <div className="space-y-2">
              <label className="text-sm font-medium text-(--text-secondary)">
                Date
              </label>
              <Popover>
                <PopoverTrigger asChild>
                  <Button
                    type="button"
                    variant="outline"
                    className={cn(
                      "w-full justify-start text-left font-normal border-(--border-color) bg-(--bg-primary) text-(--text-primary) h-11 md:h-12",
                      !date && "text-muted-foreground",
                    )}
                  >
                    <CalendarIcon className="mr-2 h-4 w-4" />
                    {date ? format(date, "PPP") : <span>Pick a date</span>}
                  </Button>
                </PopoverTrigger>
                <PopoverContent
                  className="w-auto p-0 z-50 bg-(--bg-primary) border border-(--border-color) shadow-soft squircle-md"
                  align="start"
                >
                  <Calendar
                    mode="single"
                    selected={date}
                    onSelect={(d) => d && setDate(d)}
                    initialFocus
                    className="pointer-events-auto"
                  />
                </PopoverContent>
              </Popover>
            </div>

            {/* Amount */}
            <div className="space-y-2">
              <label htmlFor="entry-amount" className="text-sm font-medium text-(--text-secondary)">
                Amount (₦)
              </label>
              <Input
                id="entry-amount"
                type="number"
                placeholder="0.00"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                aria-invalid={showErrors && amountInvalid}
                className={cn(
                  "text-lg md:text-xl font-semibold h-11 md:h-12 border-(--border-color) bg-(--bg-primary) text-(--text-primary) focus:ring-(--color-accent-yellow) focus:border-(--color-accent-yellow)",
                  showErrors && amountInvalid && "border-destructive",
                )}
                style={{ outline: "none", boxShadow: "none" }}
                min="0"
                step="0.01"
                required
              />
              {showErrors && amountInvalid && (
                <p className="text-xs text-destructive">Enter an amount greater than zero.</p>
              )}
            </div>
          </div>

          {/* Category Section - Full width */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-sm font-medium text-(--text-secondary)">
                Category
              </label>
              <button
                type="button"
                onClick={() => setShowNewCategory(!showNewCategory)}
                className="text-xs md:text-sm hover:underline flex items-center gap-1 text-(--color-accent-yellow)"
              >
                <Plus className="h-3 w-3 md:h-4 md:w-4" />
                Add custom
              </button>
            </div>

            {showNewCategory && (
              <div className="flex flex-col sm:flex-row gap-2 p-3 rounded-xl mb-2 bg-(--bg-secondary)">
                <Input
                  aria-label="New category name"
                  placeholder="Category name"
                  value={newCategoryName}
                  onChange={(e) => setNewCategoryName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      handleAddCategory();
                    }
                  }}
                  className="flex-1 border-(--border-color) bg-(--bg-primary) text-(--text-primary) focus:ring-(--color-accent-yellow) focus:border-(--color-accent-yellow) h-11"
                  style={{ outline: "none", boxShadow: "none" }}
                />
                <div className="flex gap-2">
                  <IconPicker
                    value={newCategoryIcon}
                    onChange={setNewCategoryIcon}
                  />
                  <Button
                    type="button"
                    size="icon"
                    onClick={handleAddCategory}
                    aria-label="Add category"
                    className="shrink-0 bg-(--color-accent-yellow) text-(--color-ink) hover:bg-(--color-accent-yellow)/90 squircle-md h-11 w-11"
                    disabled={isAddingCategory || !newCategoryName.trim()}
                  >
                    {isAddingCategory ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Plus className="h-4 w-4" />
                    )}
                  </Button>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    onClick={() => setShowNewCategory(false)}
                    aria-label="Cancel adding category"
                    className="shrink-0 text-(--text-secondary) h-11 w-11"
                  >
                    <X className="h-4 w-4" />
                  </Button>
                </div>
              </div>
            )}

            {/* Category list view - shows full names */}
            <div
              className="space-y-2 max-h-60 overflow-y-auto pr-1"
              role="radiogroup"
              aria-label="Category"
            >
              {sortedCategories.map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  role="radio"
                  aria-checked={categoryId === cat.id}
                  onClick={() => setCategoryId(cat.id)}
                  className={cn(
                    "w-full flex items-center gap-3 px-3 py-2.5 md:px-4 md:py-3 rounded-xl border transition-all text-left relative hover:bg-(--bg-secondary) active:scale-[0.99] duration-200",
                    categoryId === cat.id ? "shadow-soft" : "",
                    showErrors && !categoryId && "border-destructive",
                  )}
                  style={{
                    borderColor:
                      categoryId === cat.id
                        ? "var(--color-accent-yellow)"
                        : "var(--border-color)",
                    backgroundColor:
                      categoryId === cat.id
                        ? "rgba(253, 192, 32, 0.1)"
                        : "var(--bg-primary)",
                  }}
                >
                  {/* Icon */}
                  <span className="text-xl md:text-2xl shrink-0 w-8 text-center">
                    {cat.icon}
                  </span>

                  {/* Name - full width, no truncation */}
                  <span className="flex-1 text-sm md:text-base font-medium text-(--text-primary)">
                    {cat.name}
                  </span>

                  {/* Favorite star */}
                  {cat.isFavorite && (
                    <Star className="w-4 h-4 shrink-0 fill-(--color-accent-yellow) text-(--color-accent-yellow)" />
                  )}

                  {/* Check indicator when selected */}
                  {categoryId === cat.id && (
                    <span
                      className="shrink-0 w-5 h-5 rounded-full flex items-center justify-center"
                      style={{
                        backgroundColor: "var(--color-accent-yellow)",
                        color: "var(--color-ink)",
                      }}
                    >
                      <svg
                        xmlns="http://www.w3.org/2000/svg"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="3"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        className="w-3 h-3"
                      >
                        <polyline points="20 6 9 17 4 12" />
                      </svg>
                    </span>
                  )}
                </button>
              ))}
            </div>
            {showErrors && !categoryId && (
              <p className="text-xs text-destructive">Select a category.</p>
            )}
          </div>

          {/* Note - Full width */}
          <div className="space-y-2">
            <label htmlFor="entry-note" className="text-sm font-medium text-(--text-secondary)">
              Note (optional)
            </label>
            <Textarea
              id="entry-note"
              placeholder="Add a note..."
              value={note}
              onChange={(e) => setNote(e.target.value)}
              className="resize-none border-(--border-color) bg-(--bg-primary) text-(--text-primary) focus:ring-(--color-accent-yellow) focus:border-(--color-accent-yellow) min-h-[80px]"
              style={{ outline: "none", boxShadow: "none" }}
              rows={3}
            />
          </div>

          {/* Submit Button - Larger and more prominent */}
          <Button
            type="submit"
            className="w-full font-semibold py-3 md:py-4 text-base md:text-lg bg-(--color-accent-yellow) text-(--color-ink) hover:bg-(--color-accent-yellow)/90 squircle-md shadow-soft transition-all duration-200 hover:scale-[1.02] active:scale-[0.98] disabled:opacity-60"
            disabled={isSaving}
            size="lg"
          >
            {isSaving ? (
              <>
                <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                Saving...
              </>
            ) : isEditing ? (
              "Update Entry"
            ) : (
              "Save Entry"
            )}
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
