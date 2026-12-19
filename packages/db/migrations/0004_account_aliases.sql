-- Account aliases (account groups). A user-named alias can own several raw
-- accounts so a reissued card / changed account number reads as one continuous
-- account. Aliases are USER DATA: re-imports must never reset them (the worker
-- only ever touches transactions/statements/accounts rows, never alias_id).
CREATE TABLE "account_aliases" (
  "id" serial PRIMARY KEY NOT NULL,
  "name" text NOT NULL,
  "owner" "account_owner",
  "type" "account_type",
  "is_business" boolean DEFAULT false NOT NULL,
  "color" text,
  "icon" text,
  "sort_order" integer DEFAULT 0 NOT NULL,
  "notes" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "account_aliases_name_unique" UNIQUE("name")
);
--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "alias_id" integer;--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_alias_id_account_aliases_id_fk" FOREIGN KEY ("alias_id") REFERENCES "account_aliases"("id") ON DELETE no action ON UPDATE no action;
