"use client";
import { useMemo, useState } from "react";
import { toast } from "./toast";
import Swal from "sweetalert2";
import { Pencil, Trash2, X, Check, Star, Search, Plus } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/app/components/ui/button";
import { Input } from "@/app/components/ui/input";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/app/components/ui/dialog";
import { useJournal } from "@/app/context/JournalContext";
import { Category, EntryType } from "@/app/dashboard/services/bookkeeping/_components/types";
import { IconPicker } from "@/app/dashboard/services/bookkeeping/_components/IconPicker";

interface CategoryManagerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const errorMessage = (error: unknown, fallback: string) =>
  error instanceof Error ? error.message || fallback : fallback;

export function CategoryManager({ open, onOpenChange }: CategoryManagerProps) {
  const {
    categories,
    updateCategory,
    deleteCategory,
    addCategory,
    toggleCategoryFavorite,
  } = useJournal();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editIcon, setEditIcon] = useState("");
  const [editType, setEditType] = useState<EntryType | "both">("expense");
  const [filterType, setFilterType] = useState<"all" | "income" | "expense">(
    "all",
  );
  const [searchTerm, setSearchTerm] = useState("");
  const [showNewCategory, setShowNewCategory] = useState(false);
  const [newCategoryName, setNewCategoryName] = useState("");
  const [newCategoryIcon, setNewCategoryIcon] = useState("📦");
  const [newCategoryType, setNewCategoryType] = useState<EntryType>("expense");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [isAddingCategory, setIsAddingCategory] = useState(false);

  // Sort categories: favourites first (by saved order), then by name.
  // Filtering is memoised so typing in search does not re-sort every render.
  const filteredCategories = useMemo(() => {
    const query = searchTerm.trim().toLowerCase();
    return [...categories]
      .filter((cat) => {
        if (filterType === "income")
          return cat.type === "income" || cat.type === "both";
        if (filterType === "expense")
          return cat.type === "expense" || cat.type === "both";
        return true;
      })
      .filter(
        (cat) =>
          !query ||
          cat.name.toLowerCase().includes(query) ||
          cat.icon.includes(query),
      )
      .sort((a, b) => {
        if (a.isFavorite && !b.isFavorite) return -1;
        if (!a.isFavorite && b.isFavorite) return 1;
        if (a.isFavorite && b.isFavorite) {
          return (a.favoriteOrder ?? 0) - (b.favoriteOrder ?? 0);
        }
        return a.name.localeCompare(b.name);
      });
  }, [categories, filterType, searchTerm]);

  const favorites = filteredCategories.filter((c) => c.isFavorite);
  const regulars = filteredCategories.filter((c) => !c.isFavorite);

  const startEdit = (cat: Category) => {
    setEditingId(cat.id);
    setEditName(cat.name);
    setEditIcon(cat.icon);
    setEditType(cat.type);
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditName("");
    setEditIcon("");
  };

  const saveEdit = async () => {
    if (!editingId || !editName.trim() || busyId) return;

    const name = editName.trim();
    if (
      categories.some(
        (cat) =>
          cat.id !== editingId && cat.name.toLowerCase() === name.toLowerCase(),
      )
    ) {
      toast.error(`A category named "${name}" already exists`);
      return;
    }

    setBusyId(editingId);
    try {
      await updateCategory(editingId, {
        name,
        icon: editIcon,
        type: editType,
      });
      toast.success(`Category "${name}" updated`);
      cancelEdit();
    } catch (error) {
      toast.error(errorMessage(error, "Could not update category"));
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (cat: Category) => {
    if (busyId) return;

    // The confirmation is rendered on document.body. Leaving the Radix dialog
    // open traps focus and disables pointer events outside it, which makes the
    // confirmation impossible to click.
    setBusyId(cat.id);
    onOpenChange(false);
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

    let result: Awaited<ReturnType<typeof Swal.fire>>;
    try {
      result = await Swal.fire({
        title: `Delete "${cat.name}"?`,
        text: "This category will be removed from your list. This cannot be undone.",
        icon: "warning",
        showCancelButton: true,
        confirmButtonColor: "var(--destructive)",
        cancelButtonColor: "var(--text-secondary)",
        confirmButtonText: "Yes, delete it",
        cancelButtonText: "Cancel",
        background: "var(--bg-primary)",
        color: "var(--text-primary)",
        customClass: { popup: "squircle-lg" },
        returnFocus: false,
      });
    } catch (error) {
      toast.error(errorMessage(error, "Could not show confirmation"));
      setBusyId(null);
      return;
    } finally {
      onOpenChange(true);
    }

    if (!result.isConfirmed) {
      setBusyId(null);
      return;
    }

    try {
      await deleteCategory(cat.id);
      toast.success(`Category "${cat.name}" deleted`);
    } catch (error) {
      toast.error(errorMessage(error, "Could not delete category"));
    } finally {
      setBusyId(null);
    }
  };

  const handleToggleFavorite = async (cat: Category) => {
    if (busyId) return;
    setBusyId(cat.id);
    try {
      const { isFavorite } = await toggleCategoryFavorite(cat);
      toast.success(
        isFavorite
          ? `"${cat.name}" added to favourites`
          : `"${cat.name}" removed from favourites`,
      );
    } catch (error) {
      toast.error(errorMessage(error, "Could not update favourites"));
    } finally {
      setBusyId(null);
    }
  };

  const handleAddCategory = async () => {
    if (!newCategoryName.trim() || isAddingCategory) return;

    const name = newCategoryName.trim();
    if (
      categories.some((cat) => cat.name.toLowerCase() === name.toLowerCase())
    ) {
      toast.error(`A category named "${name}" already exists`);
      return;
    }

    setIsAddingCategory(true);
    try {
      await addCategory({
        name,
        icon: newCategoryIcon,
        type: newCategoryType,
      });
      toast.success(`Category "${name}" added`);
      setNewCategoryName("");
      setNewCategoryIcon("📦");
      setShowNewCategory(false);
    } catch (error) {
      toast.error(errorMessage(error, "Could not add category"));
    } finally {
      setIsAddingCategory(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-3xl max-h-[80vh] overflow-hidden flex flex-col bg-(--bg-primary) border border-(--border-color) shadow-soft squircle-lg">
        <DialogHeader>
          <DialogTitle
            className="text-xl text-(--text-primary)"
            style={{ fontFamily: "'Playfair Display', Georgia, serif" }}
          >
            Manage Categories
          </DialogTitle>
        </DialogHeader>

        {/* Search and Add Button */}
        <div className="flex gap-2 mb-4">
          <div className="flex-1 relative">
            <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 w-4 h-4 text-(--text-secondary)" />
            <Input
              aria-label="Search categories"
              placeholder="Search categories..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="pl-9 border-(--border-color) bg-(--bg-primary) text-(--text-primary) focus:ring-(--color-accent-yellow) focus:border-(--color-accent-yellow)"
              style={{ outline: "none", boxShadow: "none" }}
            />
          </div>
          <Button
            onClick={() => setShowNewCategory(true)}
            className="bg-(--color-accent-yellow) text-(--color-ink) hover:bg-(--color-accent-yellow)/90 squircle-md"
          >
            <Plus className="w-4 h-4 mr-1" />
            New
          </Button>
        </div>

        {/* Filter tabs */}
        <div
          className="flex gap-2 p-1 rounded-xl bg-(--bg-secondary)"
          role="group"
          aria-label="Filter categories by type"
        >
          {(["all", "income", "expense"] as const).map((type) => (
            <button
              key={type}
              type="button"
              onClick={() => setFilterType(type)}
              aria-pressed={filterType === type}
              className={cn(
                "flex-1 py-2 rounded-lg font-medium text-sm capitalize transition-all",
                filterType === type ? "shadow-soft" : "",
              )}
              style={{
                backgroundColor:
                  filterType === type ? "var(--bg-primary)" : "transparent",
                color:
                  filterType === type
                    ? "var(--text-primary)"
                    : "var(--text-secondary)",
              }}
            >
              {type}
            </button>
          ))}
        </div>

        {/* Categories list */}
        <div className="flex-1 overflow-y-auto space-y-4 mt-4 pr-1">
          {filteredCategories.length === 0 ? (
            <div className="py-10 text-center">
              <Search className="w-8 h-8 mx-auto mb-3 text-(--text-secondary) opacity-60" />
              <p className="text-sm font-medium text-(--text-primary)">
                No categories found
              </p>
              <p className="text-xs text-(--text-secondary) mt-1">
                Try a different search or filter.
              </p>
              <Button
                variant="outline"
                size="sm"
                className="mt-4 border-(--border-color)"
                onClick={() => {
                  setSearchTerm("");
                  setFilterType("all");
                }}
              >
                Clear filters
              </Button>
            </div>
          ) : (
            <>
              {favorites.length > 0 && (
                <div>
                  <div className="flex items-center gap-2 mb-2">
                    <Star className="w-4 h-4 text-(--color-accent-yellow)" />
                    <h3 className="text-sm font-semibold text-(--text-primary)">
                      Favourites
                    </h3>
                  </div>
                  <div className="space-y-2">
                    {favorites.map((cat) => (
                      <CategoryRow
                        key={cat.id}
                        category={cat}
                        isBusy={busyId === cat.id}
                        editingId={editingId}
                        editName={editName}
                        editIcon={editIcon}
                        editType={editType}
                        onEditChange={(field, value) => {
                          if (field === "name") setEditName(value);
                          if (field === "icon") setEditIcon(value);
                          if (field === "type")
                            setEditType(value as EntryType | "both");
                        }}
                        onStartEdit={startEdit}
                        onCancelEdit={cancelEdit}
                        onSaveEdit={saveEdit}
                        onDelete={handleDelete}
                        onToggleFavorite={handleToggleFavorite}
                      />
                    ))}
                  </div>
                </div>
              )}

              {regulars.length > 0 && (
                <div>
                  {favorites.length > 0 && (
                    <div className="flex items-center gap-2 mb-2 mt-4">
                      <div className="h-px flex-1 bg-(--border-color)" />
                      <h3 className="text-xs font-medium text-(--text-secondary)">
                        All Categories
                      </h3>
                      <div className="h-px flex-1 bg-(--border-color)" />
                    </div>
                  )}
                  <div className="space-y-2">
                    {regulars.map((cat) => (
                      <CategoryRow
                        key={cat.id}
                        category={cat}
                        isBusy={busyId === cat.id}
                        editingId={editingId}
                        editName={editName}
                        editIcon={editIcon}
                        editType={editType}
                        onEditChange={(field, value) => {
                          if (field === "name") setEditName(value);
                          if (field === "icon") setEditIcon(value);
                          if (field === "type")
                            setEditType(value as EntryType | "both");
                        }}
                        onStartEdit={startEdit}
                        onCancelEdit={cancelEdit}
                        onSaveEdit={saveEdit}
                        onDelete={handleDelete}
                        onToggleFavorite={handleToggleFavorite}
                      />
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </DialogContent>

      {/* New Category Dialog */}
      <Dialog open={showNewCategory} onOpenChange={setShowNewCategory}>
        <DialogContent className="sm:max-w-md bg-(--bg-primary) border border-(--border-color) shadow-soft squircle-lg">
          <DialogHeader>
            <DialogTitle
              className="text-xl text-(--text-primary)"
              style={{ fontFamily: "'Playfair Display', Georgia, serif" }}
            >
              Add New Category
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4 mt-4">
            <div>
              <label className="text-sm font-medium block mb-1 text-(--text-secondary)">
                Category Name
              </label>
              <Input
                autoFocus
                placeholder="e.g., Freelance, Subscription"
                value={newCategoryName}
                onChange={(e) => setNewCategoryName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") handleAddCategory();
                }}
                className="border-(--border-color) bg-(--bg-primary) text-(--text-primary) focus:ring-(--color-accent-yellow) focus:border-(--color-accent-yellow)"
                style={{ outline: "none", boxShadow: "none" }}
              />
            </div>
            <div>
              <label className="text-sm font-medium block mb-1 text-(--text-secondary)">
                Icon
              </label>
              <IconPicker
                value={newCategoryIcon}
                onChange={setNewCategoryIcon}
              />
            </div>
            <div>
              <label className="text-sm font-medium block mb-1 text-(--text-secondary)">
                Category Type
              </label>
              <div className="flex gap-2" role="group" aria-label="Category type">
                <button
                  type="button"
                  onClick={() => setNewCategoryType("income")}
                  aria-pressed={newCategoryType === "income"}
                  className={cn(
                    "flex-1 py-2 rounded-lg font-medium text-sm transition-all",
                    newCategoryType === "income"
                      ? "bg-(--color-accent-yellow) text-(--color-ink)"
                      : "bg-(--bg-secondary) text-(--text-secondary)",
                  )}
                >
                  Income
                </button>
                <button
                  type="button"
                  onClick={() => setNewCategoryType("expense")}
                  aria-pressed={newCategoryType === "expense"}
                  className={cn(
                    "flex-1 py-2 rounded-lg font-medium text-sm transition-all",
                    newCategoryType === "expense"
                      ? "bg-(--color-accent-yellow) text-(--color-ink)"
                      : "bg-(--bg-secondary) text-(--text-secondary)",
                  )}
                >
                  Expense
                </button>
              </div>
            </div>
            <div className="flex gap-2 pt-4">
              <Button
                onClick={handleAddCategory}
                disabled={!newCategoryName.trim() || isAddingCategory}
                className="flex-1 bg-(--color-accent-yellow) text-(--color-ink) hover:bg-(--color-accent-yellow)/90 squircle-md"
              >
                {isAddingCategory ? "Adding..." : "Add Category"}
              </Button>
              <Button
                variant="outline"
                onClick={() => setShowNewCategory(false)}
                className="flex-1 border-(--border-color) text-(--text-secondary) hover:bg-(--bg-secondary)"
              >
                Cancel
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </Dialog>
  );
}

interface CategoryRowProps {
  category: Category;
  isBusy: boolean;
  editingId: string | null;
  editName: string;
  editIcon: string;
  editType: EntryType | "both";
  onEditChange: (field: "name" | "icon" | "type", value: string) => void;
  onStartEdit: (cat: Category) => void;
  onCancelEdit: () => void;
  onSaveEdit: () => void;
  onDelete: (cat: Category) => void;
  onToggleFavorite: (cat: Category) => void;
}

function CategoryRow({
  category,
  isBusy,
  editingId,
  editName,
  editIcon,
  editType,
  onEditChange,
  onStartEdit,
  onCancelEdit,
  onSaveEdit,
  onDelete,
  onToggleFavorite,
}: CategoryRowProps) {
  const isEditing = editingId === category.id;
  const atBothBadge =
    category.type === "income"
      ? "rgba(0, 182, 79, 0.2)"
      : "rgba(239, 68, 68, 0.2)";

  if (isEditing) {
    return (
      <div className="flex items-center gap-3 p-3 rounded-xl bg-(--bg-primary) border border-(--border-color) shadow-soft squircle-lg">
        <IconPicker
          value={editIcon}
          onChange={(icon: string) => onEditChange("icon", icon)}
        />
        <Input
          aria-label="Category name"
          value={editName}
          onChange={(e) => onEditChange("name", e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") onSaveEdit();
            if (e.key === "Escape") onCancelEdit();
          }}
          className="flex-1 h-9 border-(--border-color) bg-(--bg-primary) text-(--text-primary) focus:ring-(--color-accent-yellow) focus:border-(--color-accent-yellow)"
          style={{ outline: "none", boxShadow: "none" }}
        />
        <select
          aria-label="Category type"
          value={editType}
          onChange={(e) => onEditChange("type", e.target.value)}
          className="h-9 px-2 rounded-md border text-sm bg-(--bg-primary) border-(--border-color) text-(--text-primary)"
        >
          <option value="income">Income</option>
          <option value="expense">Expense</option>
          <option value="both">Both</option>
        </select>
        <Button
          size="icon"
          variant="ghost"
          onClick={onSaveEdit}
          disabled={isBusy || !editName.trim()}
          aria-label="Save category"
          className="h-8 w-8 text-(--color-lemon-green)"
        >
          <Check className="h-4 w-4" />
        </Button>
        <Button
          size="icon"
          variant="ghost"
          onClick={onCancelEdit}
          disabled={isBusy}
          aria-label="Cancel editing"
          className="h-8 w-8 text-(--text-secondary)"
        >
          <X className="h-4 w-4" />
        </Button>
      </div>
    );
  }

  return (
    <div className="flex items-center gap-3 p-3 rounded-xl bg-(--bg-primary) border border-(--border-color) shadow-soft squircle-lg">
      <button
        type="button"
        onClick={() => onToggleFavorite(category)}
        disabled={isBusy}
        aria-label={
          category.isFavorite ? "Remove from favourites" : "Add to favourites"
        }
        className="hover:scale-110 transition-transform disabled:opacity-50"
      >
        <Star
          className={cn(
            "w-4 h-4",
            category.isFavorite
              ? "fill-(--color-accent-yellow) text-(--color-accent-yellow)"
              : "text-(--border-color)",
          )}
        />
      </button>
      <span className="text-xl w-8 text-center text-(--text-primary)">
        {category.icon}
      </span>
      <span className="flex-1 font-medium text-(--text-primary)">
        {category.name}
      </span>
      <span
        className="text-xs px-2 py-0.5 rounded-full capitalize"
        style={{
          backgroundColor: atBothBadge,
          color:
            category.type === "income"
              ? "var(--color-lemon-green)"
              : "var(--destructive)",
        }}
      >
        {category.type}
      </span>
      <Button
        size="icon"
        variant="ghost"
        onClick={() => onStartEdit(category)}
        disabled={isBusy}
        aria-label={`Edit ${category.name}`}
        className="h-8 w-8 text-(--text-secondary)"
      >
        <Pencil className="h-4 w-4" />
      </Button>
      {category.isCustom && (
        <Button
          size="icon"
          variant="ghost"
          onClick={() => onDelete(category)}
          disabled={isBusy}
          aria-label={`Delete ${category.name}`}
          className="h-8 w-8 text-(--text-secondary) hover:text-destructive"
        >
          <Trash2 className="h-4 w-4" />
        </Button>
      )}
    </div>
  );
}
