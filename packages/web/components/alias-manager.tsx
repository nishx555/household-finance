"use client";

import { useState } from "react";

import {
  createAlias,
  deleteAlias,
  getAliasSuggestions,
  getAliases,
  getOwnerLabels,
  getRawAccounts,
  setAccountAlias,
  setAccountName,
  updateAlias,
} from "@/lib/api";
import { accountTypeLabel, formatDate, maskedLabel, ownerLabel } from "@/lib/format";
import type { AccountAlias, OwnerLabels, RawAccount } from "@/lib/types";
import { useQuery } from "@/lib/use-query";
import { QueryBoundary } from "@/components/query-boundary";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";

export function AliasManager() {
  const data = useQuery(
    () => Promise.all([getRawAccounts(), getAliases(), getAliasSuggestions(), getOwnerLabels()]),
    [],
  );

  return (
    <QueryBoundary query={data}>
      {([rawAccounts, aliases, suggestions, ownerLabels]) => (
        <div className="space-y-4">
          {suggestions.length > 0 && (
            <div className="space-y-2">
              <p className="text-muted-foreground text-xs">
                Suggested groups (reissued cards / changed numbers). Review before applying.
              </p>
              {suggestions.map((s) => (
                <Card key={s.key}>
                  <CardContent className="flex flex-wrap items-center justify-between gap-2 p-3">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">{s.label}</p>
                      <p className="text-muted-foreground text-xs">{s.reason}</p>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      onClick={async () => {
                        const alias = await createAlias({ name: s.label });
                        for (const id of s.accountIds) await setAccountAlias(id, alias.id);
                        data.reload();
                      }}
                    >
                      Create alias
                    </Button>
                  </CardContent>
                </Card>
              ))}
            </div>
          )}

          <AliasList aliases={aliases} onChanged={data.reload} />

          <div className="space-y-1">
            <p className="text-muted-foreground text-xs">
              Every imported account. Give each its own name, or link several together (reissued
              card / changed number) so they share one name and their metrics combine.
            </p>
            <div className="space-y-2">
              {rawAccounts.map((a) => (
                <RawAccountRow
                  key={a.id}
                  account={a}
                  aliases={aliases}
                  ownerLabels={ownerLabels}
                  onChanged={data.reload}
                />
              ))}
            </div>
          </div>
        </div>
      )}
    </QueryBoundary>
  );
}

function AliasList({ aliases, onChanged }: { aliases: AccountAlias[]; onChanged: () => void }) {
  if (aliases.length === 0) {
    return <p className="text-muted-foreground text-sm">No aliases yet.</p>;
  }
  return (
    <div className="space-y-2">
      {aliases.map((alias) => (
        <AliasRow key={alias.id} alias={alias} onChanged={onChanged} />
      ))}
    </div>
  );
}

function AliasRow({ alias, onChanged }: { alias: AccountAlias; onChanged: () => void }) {
  const [name, setName] = useState(alias.name);
  const [busy, setBusy] = useState(false);
  return (
    <Card>
      <CardContent className="flex flex-wrap items-center gap-2 p-3">
        <Input
          aria-label={`Alias name ${alias.id}`}
          value={name}
          disabled={busy}
          onChange={(e) => setName(e.target.value)}
          className="max-w-[220px]"
        />
        <Badge variant="outline">{alias.accountIds.length} accounts</Badge>
        <div className="ml-auto flex gap-2">
          <Button
            type="button"
            size="sm"
            disabled={busy || name.trim() === alias.name}
            onClick={async () => {
              setBusy(true);
              try {
                await updateAlias(alias.id, { name: name.trim() });
                onChanged();
              } finally {
                setBusy(false);
              }
            }}
          >
            Rename
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await deleteAlias(alias.id);
                onChanged();
              } finally {
                setBusy(false);
              }
            }}
          >
            Delete
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function RawAccountRow({
  account,
  aliases,
  ownerLabels,
  onChanged,
}: {
  account: RawAccount;
  aliases: AccountAlias[];
  ownerLabels: OwnerLabels;
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState(account.displayName ?? "");
  const masked = maskedLabel({
    institution: account.institution,
    product: account.product,
    accountLast4: account.last4,
  });
  const linked = account.aliasId !== null;

  // Save the account's own name (one-to-one naming) when the field loses focus
  // or Enter is pressed, but only when it actually changed.
  async function saveName() {
    const next = name.trim();
    if (next === (account.displayName ?? "")) return;
    setBusy(true);
    try {
      await setAccountName(account.id, next);
      onChanged();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardContent className="flex flex-wrap items-center gap-x-3 gap-y-2 p-3 text-sm">
        <div className="min-w-0 flex-1">
          <Input
            aria-label={`Name for ${masked}`}
            value={name}
            placeholder={masked}
            disabled={busy || linked}
            title={linked ? "Linked to a group; the group name is used" : masked}
            onChange={(e) => setName(e.target.value)}
            onBlur={saveName}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.currentTarget.blur();
            }}
            className="max-w-[260px]"
          />
          <div className="text-muted-foreground mt-1 flex flex-wrap items-center gap-1.5 text-xs">
            <span className="truncate">{masked}</span>
            <Badge variant="secondary">{accountTypeLabel(account.type)}</Badge>
            <Badge variant="outline">{ownerLabel(account.owner, ownerLabels)}</Badge>
            <Badge variant="outline">{account.currency}</Badge>
            <span>
              {formatDate(account.firstDate)}–{formatDate(account.lastDate)} · {account.txnCount}{" "}
              txns
            </span>
          </div>
        </div>
        <div className="flex flex-col gap-0.5">
          <span className="text-muted-foreground text-xs">Link / merge</span>
          <Select
            aria-label={`Link ${masked} to another account`}
            value={account.aliasId ?? ""}
            disabled={busy}
            className="max-w-[200px]"
            onChange={async (e) => {
              setBusy(true);
              try {
                await setAccountAlias(account.id, e.target.value ? Number(e.target.value) : null);
                onChanged();
              } finally {
                setBusy(false);
              }
            }}
          >
            <option value="">— not linked —</option>
            {aliases.map((al) => (
              <option key={al.id} value={al.id}>
                {al.name}
              </option>
            ))}
          </Select>
        </div>
      </CardContent>
    </Card>
  );
}
