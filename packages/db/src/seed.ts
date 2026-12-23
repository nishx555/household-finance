// Seed base reference data: the category tree, the starter category rules, and
// a default USD->CAD fx rate. Idempotent - re-running inserts nothing new
// (categories dedupe on the unique name, the fx rate on (currency, as_of), and
// the starter rules are only inserted when the category_rules table is empty so
// a user's own edits are never clobbered).
//
// The category tree and rules lead with the user's stated priorities: monthly
// expenses, Travel, Salary/Income across all accounts, and Shopping/Electronics.
import { sql } from "drizzle-orm";
import { createDb } from "./index.js";
import { appSettings, categories, categoryRules, fxRates, type categoryKind } from "./schema.js";

type Kind = (typeof categoryKind.enumValues)[number];

// Electronics is a child of Shopping (set after insert). Everything else is a
// top-level category.
const baseCategories: { name: string; kind: Kind }[] = [
  // spending
  { name: "Groceries", kind: "spending" },
  { name: "Dining", kind: "spending" },
  { name: "Utilities", kind: "spending" },
  { name: "Transport", kind: "spending" },
  { name: "Fuel", kind: "spending" },
  { name: "Shopping", kind: "spending" },
  { name: "Electronics", kind: "spending" }, // child of Shopping
  { name: "Health", kind: "spending" },
  { name: "Entertainment", kind: "spending" },
  { name: "Subscriptions", kind: "spending" },
  { name: "Travel", kind: "spending" },
  { name: "Housing", kind: "spending" },
  { name: "Insurance", kind: "spending" },
  { name: "Fees & Interest", kind: "spending" },
  { name: "Uncategorized", kind: "spending" },
  // income (first-class Salary/Payroll + Other Income per user priorities)
  { name: "Salary/Payroll", kind: "income" },
  { name: "Other Income", kind: "income" },
  { name: "Interest Income", kind: "income" },
  { name: "Dividends", kind: "income" },
  { name: "Refunds", kind: "income" },
  // transfer (excluded from income and spending so nothing is double counted)
  { name: "Transfer", kind: "transfer" },
  { name: "Credit Card Payment", kind: "transfer" },
  { name: "Investment Contribution", kind: "transfer" },
  // non-spending / non-income classes (excluded from Income and Spending)
  { name: "Investments", kind: "investment" },
  { name: "FX Conversion", kind: "fx" },
  { name: "Debt Payment", kind: "debt" },
  { name: "Property Purchase", kind: "oneoff" },
  // ignore
  { name: "Ignore", kind: "ignore" },
];

// Starter rules. priority: higher number wins (the apply pass picks the
// highest-priority matching rule). Transfers/credit-card payments sit above
// category rules so an own-account movement is never counted as spend/income.
type SeedRule = {
  category: string;
  patterns: string[];
  priority: number;
  setsTransfer?: boolean;
};

const seedRules: SeedRule[] = [
  // --- Own-account transfers and credit-card payments (highest priority) ---
  {
    category: "Credit Card Payment",
    priority: 300,
    setsTransfer: true,
    patterns: [
      "payment - thank you",
      "payment thank you",
      "paiement - merci",
      "mb-credit card",
      "credit card/prt",
      "pc - payment",
      "pymt to",
      "bill payment to.*(mastercard|visa|credit card)",
      "online banking payment",
      "bill payment .*(visa|mastercard|bns|credit card|line of credit)",
    ],
  },
  {
    category: "Transfer",
    priority: 290,
    setsTransfer: true,
    patterns: [
      "internet transfer",
      "mb-transfer",
      "online transfer",
      "transfer to",
      "transfer from",
      "ws inv",
      "wealthsimple.*(transfer|funding)",
      "online banking transfer",
      "web transfer",
      "web transfer withdrawal",
      "north to south transfer",
      "br to br",
      "cash withdrawal br to br",
      "funds transfer",
      "memo - transfer",
      "interac",
      "email trnsfr",
    ],
  },
  {
    category: "Investment Contribution",
    priority: 285,
    setsTransfer: true,
    patterns: ["contribution", "rrsp contrib", "tfsa contrib", "fhsa contrib"],
  },
  // --- Income ---
  {
    category: "Salary/Payroll",
    priority: 200,
    patterns: [
      "payroll",
      "pay/paie",
      "payroll dep",
      "payroll deposit",
      "direct deposit",
      "dir dep",
      "dir dp",
      "payment from.*payroll",
      "salary",
      "paie de",
      "pay - ",
      "payment - payroll",
      // Common Canadian payroll processors.
      "adp canada",
      "ceridian",
      "dayforce",
      "payworks",
      "nethris",
      "adp pay",
    ],
  },
  {
    category: "Other Income",
    priority: 150,
    patterns: ["e-transfer received", "etransfer received", "canada.*(gst|hst)", "cra ", "gst/hst"],
  },
  { category: "Interest Income", priority: 150, patterns: ["interest paid", "credit interest"] },
  { category: "Dividends", priority: 150, patterns: ["dividend", "distribution", "div reinvest"] },
  // --- Non-spending / non-income classes (label the movement; not transfers) ---
  {
    category: "FX Conversion",
    priority: 130,
    patterns: ["foreign exchange", "online banking foreign exchange"],
  },
  {
    category: "Debt Payment",
    priority: 130,
    patterns: ["mortgage payment", "loan payment", "loans ", "loan ", "financing payment"],
  },
  {
    category: "Investments",
    priority: 125,
    patterns: ["gic purchase", "matured gic", "gic redemption", "^buy ", "^sell ", "etf"],
  },
  // --- Travel (airlines, lodging, car rental, agencies) ---
  {
    category: "Travel",
    priority: 120,
    patterns: [
      "lufthansa",
      "air canada",
      "aircanada",
      "air can", // AIR CAN* statement descriptors
      "westjet",
      "air transat",
      "porter airlines",
      "united airlines",
      "delta air",
      "american airlines",
      "british airways",
      "emirates",
      "klm",
      "expedia",
      "booking.com",
      "airbnb",
      "marriott",
      "hilton",
      "hyatt",
      "hertz",
      "avis",
      "enterprise rent",
      "trip.com",
      "vrbo",
      // More airlines seen uncategorised on statements.
      "airindia",
      "air india",
      "etihad",
      "aeromexico",
      "budgetair",
      "bkg", // BKG* booking-aggregator descriptors
      "booking",
      // Car rentals.
      "sixt",
      "renault eurodrive",
      "global rent a car", // IZI*GLOBAL RENT A CAR
    ],
  },
  // --- Electronics (dedicated subcategory of Shopping) ---
  {
    category: "Electronics",
    priority: 115,
    patterns: [
      "best buy",
      "canada computers",
      "memory express",
      "the source",
      "newegg",
      "dell canada",
      "lenovo",
      "samsung",
      "apple store",
    ],
  },
  // --- Subscriptions (keep separate from Shopping/Electronics) ---
  {
    category: "Subscriptions",
    priority: 110,
    patterns: [
      "netflix",
      "spotify",
      "disney plus",
      "disney+",
      "apple.com/bill",
      "icloud",
      "google.*storage",
      "youtube premium",
      "amazon prime",
      "crave",
    ],
  },
  // --- General shopping (Amazon/Costco ambiguous; user can recategorize) ---
  {
    category: "Shopping",
    priority: 100,
    patterns: [
      "amazon",
      "walmart",
      "costco wholesale",
      "ikea",
      "winners",
      "the bay",
      "hudson",
      // Foreign department stores seen uncategorised on travel statements.
      "galeries lafayette",
      "corte ingles",
      "harrods",
      "selfridges",
      "printemps",
      "la rinascente",
      "takashimaya",
      "marks & spencer",
      "marks and spencer",
      "de bijenkorf",
      "galeria kaufhof",
    ],
  },
  // --- Everyday categories ---
  {
    category: "Groceries",
    priority: 100,
    patterns: [
      "loblaws",
      "no frills",
      "metro",
      "sobeys",
      "food basics",
      "longo",
      "zehrs",
      "farm boy",
    ],
  },
  {
    category: "Dining",
    priority: 100,
    patterns: [
      "restaurant",
      "tim hortons",
      "starbucks",
      "mcdonald",
      "uber eats",
      "doordash",
      "skipthedishes",
    ],
  },
  {
    category: "Fuel",
    priority: 100,
    patterns: ["petro-canada", "petro canada", "esso", "shell", "ultramar", "husky"],
  },
  {
    category: "Transport",
    priority: 100,
    patterns: ["uber", "lyft", "presto", "go transit", "ttc", "parking"],
  },
  {
    category: "Utilities",
    priority: 100,
    patterns: ["enbridge", "hydro", "telus", "rogers", "bell canada", "alectra"],
  },
  {
    category: "Fees & Interest",
    priority: 90,
    patterns: [
      "interest charge",
      "overlimit",
      "nsf fee",
      "service charge",
      "monthly fee",
      "annual fee",
    ],
  },
  // --- Generic public brands / chains (Track A) ---
  // Public merchant brands and chains only, drawn from the most common
  // uncategorised living-expense spending. NEVER personal names, e-transfer
  // recipients, employers or numbered companies - those stay as the user's own
  // rules in their private database, never seeded here.
  {
    // Airlines, car rental and travel eSIMs seen on statements (descriptors
    // append booking refs, so match the brand stem, e.g. "AIR TRANSACS6JVO").
    category: "Travel",
    priority: 120,
    patterns: [
      "cathay",
      "latam",
      "condor",
      "pegasus",
      "flynas",
      "lynx air",
      "porter ai", // PORTER AI<ref> / PORTER AIR
      "air transa", // AIR TRANSAT and AIR TRANSA<ref>
      "airalo",
      "car rental",
    ],
  },
  {
    category: "Insurance",
    priority: 100,
    patterns: ["aviva general insuranc"],
  },
  {
    category: "Electronics",
    priority: 115,
    patterns: ["bestbuy", "apple.com/ca"],
  },
  {
    category: "Health",
    priority: 100,
    patterns: [
      "pharmacy",
      "rexall",
      "shoppers drug mart",
      "walgreens",
      "cvs pharmacy",
      "guardian pharmacy",
    ],
  },
  {
    category: "Groceries",
    priority: 100,
    patterns: ["whole foods", "freshco", "safeway", "instacart"],
  },
  {
    // Grocery delivery via Costco: beat the generic Costco->Shopping rule below.
    category: "Groceries",
    priority: 105,
    patterns: ["costco by instacart"],
  },
  {
    category: "Shopping",
    priority: 100,
    patterns: [
      "costco",
      "temu",
      "home depot",
      "canadian tire",
      "dollarama",
      "staples",
      "lowes",
      "sephora",
      "lcbo",
      "wal.?mart", // WALMART / WAL-MART / WAL*MART / WAL MART
    ],
  },
  {
    category: "Dining",
    priority: 100,
    patterns: [
      "boston pizza",
      "domino",
      "pizza hut",
      "pizza pizza",
      "pizza",
      "subway",
      "a&w",
      "chipotle",
      "swiss chalet",
    ],
  },
  {
    category: "Fuel",
    priority: 100,
    patterns: ["petrocan"],
  },
  {
    // Costco fuel: beat the generic Costco->Shopping rule below.
    category: "Fuel",
    priority: 105,
    patterns: ["costco gas"],
  },
  {
    category: "Transport",
    priority: 100,
    patterns: ["407 etr", "hwy407"],
  },
  {
    category: "Utilities",
    priority: 100,
    patterns: [
      "bell mobility",
      "freedom mobile",
      "fido",
      "koodo",
      "virgin mobile",
      "virgin plus",
      "chatr",
    ],
  },
];

// Default manual USD->CAD rate used when no nearer rate exists. CAD is 1.0 by
// convention and never stored. Update via a later fx-rate admin flow.
const defaultFxRate = {
  currency: "USD",
  asOf: "2026-01-01",
  rateToCad: "1.40000000",
};

async function seed(): Promise<void> {
  const db = createDb();

  const insertedCategories = await db
    .insert(categories)
    .values(baseCategories)
    .onConflictDoNothing({ target: categories.name })
    .returning({ id: categories.id });

  // Link Electronics under Shopping.
  const allCategories = await db
    .select({ id: categories.id, name: categories.name })
    .from(categories);
  const byName = new Map(allCategories.map((c) => [c.name, c.id]));
  const shoppingId = byName.get("Shopping");
  const electronicsId = byName.get("Electronics");
  if (shoppingId && electronicsId) {
    await db
      .update(categories)
      .set({ parentId: shoppingId })
      .where(sql`${categories.id} = ${electronicsId}`);
  }

  // Sync starter rules on every run: insert any seed rule that is missing
  // (keyed by pattern + field + match_type + category), never modifying or
  // deleting existing or user-edited rules. This lets new starter rules reach an
  // already-populated database on deploy, while a user's own edits survive.
  const ruleRows = seedRules.flatMap((rule) => {
    const categoryId = byName.get(rule.category);
    if (!categoryId) return [];
    return rule.patterns.map((pattern) => ({
      matchType: /[.*+?^${}()|[\]\\]/.test(pattern) ? ("regex" as const) : ("contains" as const),
      field: "description" as const,
      pattern,
      priority: rule.priority,
      categoryId,
      setsTransfer: rule.setsTransfer ?? false,
    }));
  });
  const existingRules = await db
    .select({
      pattern: categoryRules.pattern,
      field: categoryRules.field,
      matchType: categoryRules.matchType,
      categoryId: categoryRules.categoryId,
    })
    .from(categoryRules);
  const existingRuleKeys = new Set(
    existingRules.map((r) => `${r.pattern}|${r.field}|${r.matchType}|${r.categoryId}`),
  );
  const missingRuleRows = ruleRows.filter(
    (r) => !existingRuleKeys.has(`${r.pattern}|${r.field}|${r.matchType}|${r.categoryId}`),
  );
  let insertedRuleCount = 0;
  if (missingRuleRows.length > 0) {
    const inserted = await db
      .insert(categoryRules)
      .values(missingRuleRows)
      .returning({ id: categoryRules.id });
    insertedRuleCount = inserted.length;
  }

  const insertedFx = await db
    .insert(fxRates)
    .values(defaultFxRate)
    .onConflictDoNothing({ target: [fxRates.currency, fxRates.asOf] })
    .returning({ id: fxRates.id });

  // App settings seeded with privacy-safe defaults (no real names committed). A
  // user's later edits via the API are never clobbered (onConflictDoNothing):
  //  - household.name_patterns: own-name substrings for transfer detection (empty).
  //  - owner.name_markers: statement-name substrings that map an account to an
  //    owner slot during ingestion (empty; the user fills in their own names).
  //  - owner.labels: human-readable label per owner slot (generic defaults; the
  //    user renames them to their own names in their local, private database).
  const insertedSettings = await db
    .insert(appSettings)
    .values([
      { key: "household.name_patterns", value: { patterns: [] } },
      { key: "owner.name_markers", value: { person_a: [], person_b: [], corp: [] } },
      {
        key: "owner.labels",
        value: {
          person_a: "Person A",
          person_b: "Person B",
          joint: "Joint",
          corp: "Business",
          unknown: "Other",
        },
      },
    ])
    .onConflictDoNothing({ target: appSettings.key })
    .returning({ key: appSettings.key });

  console.log(
    `Seed complete: ${insertedCategories.length} new categories, ` +
      `${insertedRuleCount} new category rules, ${insertedFx.length} new fx rate(s), ` +
      `${insertedSettings.length} new setting(s).`,
  );
  process.exit(0);
}

seed().catch((err) => {
  console.error(err);
  process.exit(1);
});
