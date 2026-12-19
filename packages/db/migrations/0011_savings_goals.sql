-- =========================================================================
-- Savings goals. User data for the Savings page: a goal (savings_goals) solved
-- either way — a fixed target date -> required monthly contribution, or a fixed
-- monthly contribution -> months/years to the goal — plus an optional link from
-- a goal to one or more accounts (savings_goal_accounts) so the current amount
-- and progress come from actual balances. Money is integer cents; the expected
-- annual return is integer basis points (no float persisted). Additive,
-- forward-only; touches no existing table, enum or view, and resets nothing.
-- =========================================================================
CREATE TYPE "savings_goal_mode" AS ENUM('target_date', 'contribution');--> statement-breakpoint
CREATE TABLE "savings_goals" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"target_amount_cents" bigint NOT NULL,
	"current_amount_cents" bigint DEFAULT 0 NOT NULL,
	"mode" "savings_goal_mode" NOT NULL,
	"target_date" date,
	"monthly_contribution_cents" bigint,
	"expected_return_bps" integer DEFAULT 0 NOT NULL,
	"start_month" char(7),
	"currency" char(3) DEFAULT 'CAD' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "savings_goal_accounts" (
	"id" serial PRIMARY KEY NOT NULL,
	"goal_id" integer NOT NULL,
	"account_id" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "savings_goal_accounts_goal_account_key" UNIQUE("goal_id","account_id")
);
--> statement-breakpoint
ALTER TABLE "savings_goal_accounts" ADD CONSTRAINT "savings_goal_accounts_goal_id_savings_goals_id_fk" FOREIGN KEY ("goal_id") REFERENCES "public"."savings_goals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "savings_goal_accounts" ADD CONSTRAINT "savings_goal_accounts_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "savings_goal_accounts_goal_id_idx" ON "savings_goal_accounts" USING btree ("goal_id");
