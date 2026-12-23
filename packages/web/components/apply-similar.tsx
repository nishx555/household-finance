"use client";

// "Learn from me": after the user sets a category on a transaction (or picks a
// Needs-review group), this dialog offers to apply that category to every
// similar transaction (same normalised merchant / description pattern). It
// previews the affected count first, and a checkbox creates a category rule so
// future imports follow the same decision. Manual rows are never overwritten;
// the preview reports how many are kept.
import { useEffect, useState } from "react";

import { applySimilar, previewSimilar } from "@/lib/review";
import type { ApplySimilarResult } from "@/lib/review-types";
import type { Category } from "@/lib/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";

export function ApplySimilarDialog({
  open,
  onClose,
  categories,
  initialPattern,
  initialCategoryId,
  sampleDescription,
  onApplied,
}: {
  open: boolean;
  onClose: () => void;
  categories: Category[];
  initialPattern: string;
  initialCategoryId: number | null;
  sampleDescription?: string;
  onApplied?: (result: ApplySimilarResult) => void;
}) {
  const [pattern, setPattern] = useState(initialPattern);
  const [categoryId, setCategoryId] = useState<number | null>(initialCategoryId);
  const [createRule, setCreateRule] = useState(true);
  const [preview, setPreview] = useState<{ applicable: number; skippedManual: number } | null>(
    null,
  );
  const [busy, setBusy] = useState(false);

  // Reset the form each time the dialog opens for a new transaction/group.
  useEffect(() => {
    if (open) {
      setPattern(initialPattern);
      setCategoryId(initialCategoryId);
      setCreateRule(true);
      setPreview(null);
    }
  }, [open, initialPattern, initialCategoryId]);

  // Debounced preview of how many rows the current pattern would touch.
  useEffect(() => {
    if (!open) return;
    const trimmed = pattern.trim();
    if (!trimmed) {
      setPreview(null);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const res = await previewSimilar({ pattern: trimmed });
        if (!cancelled) setPreview({ applicable: res.applicable, skippedManual: res.skippedManual });
      } catch {
        if (!cancelled) setPreview(null);
      }
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, pattern]);

  if (!open) return null;

  async function onApply() {
    const trimmed = pattern.trim();
    if (!trimmed || categoryId === null) return;
    setBusy(true);
    try {
      const result = await applySimilar({ pattern: trimmed, categoryId, createRule });
      onApplied?.(result);
      onClose();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-40 flex items-end justify-center md:items-center"
      role="dialog"
      aria-modal="true"
      aria-label="Apply to all similar"
    >
      <button
        type="button"
        aria-label="Close"
        className="absolute inset-0 bg-black/30"
        onClick={onClose}
      />
      <div className="bg-background relative z-10 w-full max-w-md space-y-3 rounded-t-xl border p-4 shadow-lg md:rounded-xl">
        <div>
          <h2 className="text-base font-semibold">Apply to all similar</h2>
          {sampleDescription && (
            <p className="text-muted-foreground mt-0.5 truncate text-xs" title={sampleDescription}>
              {sampleDescription}
            </p>
          )}
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="apply-similar-pattern">Match pattern</Label>
          <Input
            id="apply-similar-pattern"
            value={pattern}
            onChange={(e) => setPattern(e.target.value)}
            placeholder="e.g. WHOLE FOODS"
          />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="apply-similar-category">Category</Label>
          <Select
            id="apply-similar-category"
            aria-label="Category to apply"
            value={categoryId ?? ""}
            onChange={(e) => setCategoryId(e.target.value ? Number(e.target.value) : null)}
          >
            <option value="">Choose a category…</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        </div>

        <p className="text-muted-foreground text-sm" data-apply-preview>
          {preview === null
            ? "Counting similar transactions…"
            : `${preview.applicable} similar transaction${preview.applicable === 1 ? "" : "s"} will be categorised` +
              (preview.skippedManual > 0
                ? `, ${preview.skippedManual} manual kept.`
                : ".")}
        </p>

        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={createRule}
            onChange={(e) => setCreateRule(e.target.checked)}
            className="h-4 w-4"
          />
          Create a rule so future imports follow this
        </label>

        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" variant="outline" size="sm" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={onApply}
            disabled={busy || categoryId === null || pattern.trim() === ""}
          >
            {busy ? "Applying…" : "Apply"}
          </Button>
        </div>
      </div>
    </div>
  );
}
