import { sql } from 'drizzle-orm'
import type { TransactionalDatabase } from '@openprim/db'
import { pushSchema as cart } from '@openprim/commerce-cart/store-db'
import { pushSchema as catalog } from '@openprim/commerce-catalog'
import { pushSchema as inventory } from '@openprim/commerce-inventory'
import { pushSchema as orders } from '@openprim/commerce-orders'
import { pushAccountsSchema } from '@openprim/ledger/accounts'
import { pushOrderFinanceSchema } from '@openprim/commerce-orders/finance'
import { pushSchema as promotions } from '@openprim/commerce-promotions'
import { pushSchema as fulfillment } from '@openprim/commerce-fulfillment'
import { pushManualSchema } from '@openprim/commerce-marketplace/manual'
import { pushSchema as marketplace } from '@openprim/commerce-marketplace'
import { pushSchema as affiliate } from '@openprim/affiliate'
import { pushProgramsSchema } from '@openprim/commerce-marketplace/programs'
import { pushProgramConversionsSchema } from '@openprim/commerce-marketplace/conversions'
import { pushWelcomeSchema } from '@openprim/commerce-marketplace/welcome'
import { pushPurchaseSchema } from '@openprim/commerce-marketplace/purchase'
import { pushSchema as outbox } from '@openprim/jobs/outbox'
import { pushMarketplaceSettlementSchema } from '@openprim/commerce-marketplace/settlement'
import { pushSchema } from '@openprim/invoicing/issuers'
import { pushSchema as pushDocuments } from '@openprim/invoicing/documents'
import { pushMarketplaceDocumentsSchema } from '@openprim/commerce-marketplace/documents'
import type { BlueprintSchema } from './schema.js'

/** Independent fixture DDL only. Every domain migration remains in its public module. */
export async function prepareDatabase(db: TransactionalDatabase<BlueprintSchema>): Promise<void> {
  await catalog(db); await cart(db); await inventory(db); await orders(db); await pushAccountsSchema(db); await pushOrderFinanceSchema(db)
  await promotions(db); await fulfillment(db); await pushManualSchema(db); await marketplace(db); await affiliate(db); await outbox(db)
  const statements = [
    sql`CREATE TABLE blueprint_customer (id uuid PRIMARY KEY, name text NOT NULL, email text NOT NULL UNIQUE,
      status text NOT NULL CHECK(status IN ('active','suspended','closed')), is_member boolean NOT NULL,
      phone_index text, email_index text, visitor_ref text, created_at timestamptz(3) NOT NULL)`,
    sql`CREATE TABLE blueprint_registration (user_id uuid PRIMARY KEY REFERENCES blueprint_customer(id), event_id text NOT NULL UNIQUE,
      created_at timestamptz(3) NOT NULL, receipt_id uuid, visitor_ref text, bot_score integer)`,
    sql`CREATE TABLE blueprint_card (user_id uuid NOT NULL REFERENCES blueprint_customer(id), fingerprint text NOT NULL)`,
    sql`CREATE TABLE blueprint_provider_charge (key text PRIMARY KEY, ref text NOT NULL UNIQUE, amount bigint NOT NULL CHECK(amount>0),
      currency text NOT NULL, settled_at timestamptz(3) NOT NULL)`,
    sql`CREATE TABLE blueprint_provider_refund (key text PRIMARY KEY, charge_key text NOT NULL REFERENCES blueprint_provider_charge(key),
      ref text NOT NULL UNIQUE, amount bigint NOT NULL CHECK(amount>0), currency text NOT NULL)`,
    sql`CREATE TABLE blueprint_invoice_account (key text PRIMARY KEY, identity text NOT NULL UNIQUE)`,
    sql`CREATE TABLE blueprint_invoice_receipt (key text PRIMARY KEY, account_key text NOT NULL REFERENCES blueprint_invoice_account(key),
      original_spec text NOT NULL, currency text NOT NULL, document_type text NOT NULL, total_minor bigint NOT NULL CHECK(total_minor>=0), result jsonb NOT NULL)`,
    sql`CREATE TABLE blueprint_provider_payout (payout_id uuid PRIMARY KEY, original text NOT NULL,
      provider_ref text NOT NULL UNIQUE, paid boolean NOT NULL DEFAULT false)`,
  ]
  for (const statement of statements) await db.execute(statement)
  await pushProgramsSchema(db); await pushProgramConversionsSchema(db); await pushWelcomeSchema(db); await pushPurchaseSchema(db)
  await pushMarketplaceSettlementSchema(db); await pushSchema(db); await pushDocuments(db); await pushMarketplaceDocumentsSchema(db)
}
