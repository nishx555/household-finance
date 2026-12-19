-- One-to-one account naming. Each raw account can be given its own name
-- directly, without first creating an alias (group). This is USER DATA:
-- re-imports must never reset it (the worker only ever writes the resolver
-- fields -- institution/product/type/owner/currency/last4 -- never display_name).
-- Name resolution everywhere an account is shown: alias name when linked, else
-- this display_name, else the masked "Institution product ····last4" default.
ALTER TABLE "accounts" ADD COLUMN "display_name" text;
