"use client";

import { getDocuments } from "@/lib/api";
import { formatDate } from "@/lib/format";
import type { DocumentRecord, ParseStatus } from "@/lib/types";
import { useQuery } from "@/lib/use-query";
import { PageHeading } from "@/components/page-heading";
import { QueryBoundary } from "@/components/query-boundary";
import { UploadDropzone } from "@/components/upload-dropzone";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";

const STATUS: Record<ParseStatus, { label: string; variant: BadgeProps["variant"] }> = {
  parsed: { label: "Parsed", variant: "success" },
  pending: { label: "Pending", variant: "secondary" },
  skipped: { label: "Skipped", variant: "outline" },
  needs_password: { label: "Needs password", variant: "warning" },
  failed: { label: "Failed", variant: "destructive" },
};

const ATTENTION: ParseStatus[] = ["needs_password", "failed", "skipped"];

export default function DocumentsPage() {
  const query = useQuery(getDocuments, []);
  return (
    <>
      <PageHeading title="Documents" subtitle="Import status for every uploaded file." />
      <div className="space-y-5">
        <UploadDropzone onUploaded={query.reload} />
        <QueryBoundary query={query}>{(docs) => <DocumentList docs={docs} />}</QueryBoundary>
      </div>
    </>
  );
}

function DocumentList({ docs }: { docs: DocumentRecord[] }) {
  if (docs.length === 0) {
    return <p className="text-muted-foreground text-sm">No documents imported yet.</p>;
  }
  const needsAttention = docs.filter((d) => ATTENTION.includes(d.parseStatus));
  const ok = docs.filter((d) => !ATTENTION.includes(d.parseStatus));

  return (
    <div className="space-y-5">
      {needsAttention.length > 0 && (
        <section>
          <h2 className="mb-2 text-sm font-medium">Needs attention</h2>
          <div className="space-y-2">
            {needsAttention.map((doc) => (
              <DocumentRow key={doc.id} doc={doc} />
            ))}
          </div>
        </section>
      )}
      <section>
        <h2 className="text-muted-foreground mb-2 text-sm font-medium">All documents</h2>
        <div className="space-y-2">
          {ok.map((doc) => (
            <DocumentRow key={doc.id} doc={doc} />
          ))}
        </div>
      </section>
    </div>
  );
}

function DocumentRow({ doc }: { doc: DocumentRecord }) {
  const status = STATUS[doc.parseStatus];
  return (
    <Card>
      <CardContent className="p-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="truncate text-sm font-medium" title={doc.originalName}>
              {doc.originalName}
            </p>
            <p className="text-muted-foreground text-xs">
              {doc.institution ?? "Unrecognised"}
              {doc.periodEnd ? ` · ${formatDate(doc.periodEnd)}` : ""}
            </p>
          </div>
          <Badge variant={status.variant}>{status.label}</Badge>
        </div>
        {doc.errorReason && (
          <p className="text-muted-foreground mt-2 text-xs">{doc.errorReason}</p>
        )}
      </CardContent>
    </Card>
  );
}
