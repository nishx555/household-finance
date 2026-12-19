-- =========================================================================
-- Income payer aliases. User data for the Income breakdown page: a named,
-- canonical payer (payer_aliases) and the set of raw/normalised payer strings
-- merged into it (payer_alias_strings). Additive, forward-only; touches no
-- existing table, enum or view, and resets nothing. The real payer names and
-- company numbers live only in the user's private database and are never
-- committed here.
-- =========================================================================
CREATE TABLE "payer_aliases" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payer_aliases_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "payer_alias_strings" (
	"id" serial PRIMARY KEY NOT NULL,
	"alias_id" integer NOT NULL,
	"payer_string" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payer_alias_strings_payer_string_unique" UNIQUE("payer_string")
);
--> statement-breakpoint
ALTER TABLE "payer_alias_strings" ADD CONSTRAINT "payer_alias_strings_alias_id_payer_aliases_id_fk" FOREIGN KEY ("alias_id") REFERENCES "public"."payer_aliases"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "payer_alias_strings_alias_id_idx" ON "payer_alias_strings" USING btree ("alias_id");
