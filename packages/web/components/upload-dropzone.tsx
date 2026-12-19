"use client";

import { useRef, useState } from "react";
import { UploadCloud } from "lucide-react";

import { ApiError, uploadDocuments } from "@/lib/api";
import type { UploadResult } from "@/lib/types";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { cn } from "@/lib/utils";

function statusBadge(result: UploadResult) {
  switch (result.status) {
    case "accepted":
      return <Badge variant="success">Accepted</Badge>;
    case "duplicate":
      return <Badge variant="warning">Duplicate</Badge>;
    case "error":
      return <Badge variant="destructive">Error</Badge>;
  }
}

export function UploadDropzone({ onUploaded }: { onUploaded?: () => void }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [results, setResults] = useState<UploadResult[]>([]);

  async function handleFiles(fileList: FileList | null) {
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList).filter((f) => f.type === "application/pdf" || f.name.toLowerCase().endsWith(".pdf"));
    if (files.length === 0) {
      setError("Only PDF statements can be uploaded.");
      return;
    }
    setError(undefined);
    setBusy(true);
    try {
      const uploaded = await uploadDocuments(files);
      setResults(uploaded);
      onUploaded?.();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Upload failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3">
      <div
        role="button"
        tabIndex={0}
        aria-label="Upload PDF statements"
        onClick={() => inputRef.current?.click()}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") inputRef.current?.click();
        }}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          void handleFiles(e.dataTransfer.files);
        }}
        className={cn(
          "flex cursor-pointer flex-col items-center gap-2 rounded-lg border border-dashed p-6 text-center transition-colors",
          dragging ? "border-primary bg-muted" : "border-border",
        )}
      >
        <UploadCloud className="text-muted-foreground h-7 w-7" aria-hidden />
        <p className="text-sm font-medium">{busy ? "Uploading…" : "Drop PDF statements here"}</p>
        <p className="text-muted-foreground text-xs">or tap to choose files</p>
        <input
          ref={inputRef}
          type="file"
          accept="application/pdf,.pdf"
          multiple
          className="hidden"
          onChange={(e) => {
            void handleFiles(e.target.files);
            e.target.value = "";
          }}
        />
      </div>

      {error && (
        <p role="alert" className="text-destructive text-sm">
          {error}
        </p>
      )}

      {results.length > 0 && (
        <Card>
          <CardContent className="space-y-2 p-3">
            {results.map((result) => (
              <div
                key={result.fileName}
                className="flex items-center justify-between gap-2 text-sm"
              >
                <span className="min-w-0 truncate" title={result.fileName}>
                  {result.fileName}
                </span>
                {statusBadge(result)}
              </div>
            ))}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
