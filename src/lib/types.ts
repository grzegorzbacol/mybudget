export type FamilyRole = "owner" | "admin" | "member";
export type AccountType =
  | "checking"
  | "savings"
  | "cash"
  | "credit"
  | "investment"
  | "property"
  | "vehicle"
  | "other_asset"
  | "loan"
  | "mortgage"
  | "other_liability";
export type TransactionSource = "manual" | "ocr" | "import";
export type GoalType = "target_balance" | "monthly_contribution" | "pay_off" | "emergency_fund";
export type CategoryKind = "expense" | "income";
export type ScheduleFrequency = "once" | "weekly" | "biweekly" | "monthly" | "yearly" | "custom";
export type PaymentStatus = "upcoming" | "paid" | "overdue";

export interface Profile {
  id: string;
  email: string | null;
  display_name: string | null;
  avatar_url: string | null;
}

export interface Family {
  id: string;
  name: string;
  created_by: string | null;
  invite_code: string;
  currency: string;
  /** Transakcje sprzed tej daty nie są importowane (bank, Lidl). */
  start_date?: string | null;
  /** Konto źródłowe zasileń kartą („Top-Up by *dddd”), gdy nie wskaże go obciążenie ani mapa kart; NULL = heurystyka. */
  card_topup_account_id?: string | null;
  created_at: string;
}

export interface FamilyMember {
  id: string;
  family_id: string;
  user_id: string;
  role: FamilyRole;
  joined_at: string;
  profile?: Profile;
}

export interface Account {
  id: string;
  family_id: string;
  name: string;
  type: AccountType;
  balance: number;
  currency: string;
  owner_user_id: string | null;
  created_at: string;
  on_budget?: boolean;
  /** Saldo według banku z ostatniej synchronizacji Enable Banking (NULL: konto bez mapowania). */
  bank_balance?: number | null;
  /** Kod salda ISO 20022 (ITAV = dostępne, CLBD = księgowe). */
  bank_balance_type?: string | null;
  bank_balance_at?: string | null;
  /** Końcówki kart (4 cyfry) tego konta — zasilenia „Top-Up by *dddd” z nich to transfery z tego konta. */
  card_endings?: string[] | null;
}

export interface BudgetCategory {
  id: string;
  family_id: string;
  group_name: string;
  name: string;
  icon: string;
  color: string;
  sort_order: number;
  kind?: CategoryKind;
  /** Set on the envelope that reserves cash to pay this credit card. */
  payment_account_id?: string | null;
}

export interface BudgetAllocation {
  id: string;
  family_id: string;
  category_id: string;
  year: number;
  month: number;
  allocated: number;
  activity: number;
  available: number;
  rollover: boolean;
  moved?: number;
  category?: BudgetCategory;
}

export interface Transaction {
  id: string;
  family_id: string;
  account_id: string;
  category_id: string | null;
  added_by: string | null;
  paid_by?: string | null;
  amount: number;
  payee: string;
  memo: string;
  date: string;
  cleared: boolean;
  source: TransactionSource;
  receipt_url: string | null;
  /** Paragon bez pokrycia w banku po okresie oczekiwania — prawdopodobnie gotówka. */
  payment_unconfirmed?: boolean;
  created_at: string;
  transfer_account_id?: string | null;
  transfer_id?: string | null;
  scheduled_id?: string | null;
  account?: Account;
  transfer_account?: Account;
  category?: BudgetCategory;
  profile?: Profile;
  category_splits?: Array<{
    category_id: string;
    amount: number;
    category?: Pick<BudgetCategory, "id" | "name" | "icon"> | null;
  }>;
}

export interface ScheduledTransaction {
  id: string;
  family_id: string;
  account_id: string;
  transfer_account_id: string | null;
  category_id: string | null;
  amount: number;
  payee: string;
  memo: string;
  next_date: string;
  frequency: ScheduleFrequency;
  interval_days?: number | null;
  end_date: string | null;
  auto_enter: boolean;
  enabled: boolean;
  created_at: string;
  account?: Account;
  transfer_account?: Account;
  category?: BudgetCategory;
}

export interface ScheduledOccurrence {
  id: string;
  family_id: string;
  scheduled_id: string;
  due_date: string;
  status: "paid" | "skipped";
  amount: number | null;
  transaction_id: string | null;
  paid_at: string | null;
  created_at: string;
}

export interface PaymentItem {
  id: string;
  scheduledId: string;
  occurrenceId: string | null;
  transactionId: string | null;
  payee: string;
  amount: number;
  dueDate: string;
  status: PaymentStatus;
  categoryId: string | null;
  categoryName: string | null;
  accountId: string;
  accountName: string | null;
  frequency: ScheduleFrequency;
  intervalDays: number | null;
  enabled: boolean;
  canPay: boolean;
  canUndo: boolean;
  inferredPaid: boolean;
}

export interface PaymentSummary {
  upcomingCount: number;
  upcomingAmount: number;
  overdueCount: number;
  overdueAmount: number;
  paidCount: number;
  paidAmount: number;
}

export interface PaymentsBoard {
  year: number;
  month: number;
  from: string;
  to: string;
  today: string;
  summary: PaymentSummary;
  items: PaymentItem[];
  rules: ScheduledTransaction[];
  warning?: string;
}

export interface Goal {
  id: string;
  family_id: string;
  category_id: string;
  target_amount: number;
  target_date: string | null;
  type: GoalType;
  priority?: number;
  category?: BudgetCategory;
}

export interface CreditCardBudgetStatus {
  accountId: string;
  accountName: string;
  categoryId: string;
  /** Positive amount owed on the card. */
  debt: number;
  /** Money sitting in the card's payment envelope. */
  reserved: number;
  /** Debt that is not yet reserved — old balance or new overspending. */
  unfunded: number;
  /** Card spending the category could not cover. New debt, not Ready to Assign. */
  overspent: number;
}

export interface BudgetMonthData {
  year: number;
  month: number;
  readyToAssign: number;
  incomeThisMonth: number;
  totalAllocated: number;
  totalMoved: number;
  totalActivity: number;
  totalAvailable: number;
  onBudgetBalance: number;
  /** On-budget cash used for Ready to Assign (transfers from tracking/CC do not inflate it). Identity: onBudgetCash = readyToAssign + totalAvailable. */
  onBudgetCash?: number;
  /** Posted non-opening, non-transfer activity on on-budget loans, plus uncovered card debt. */
  liabilityDelta?: number;
  /** On-budget credit cards: debt versus cash reserved in the payment envelope. */
  creditCards?: CreditCardBudgetStatus[];
  /** Net transfer amounts on Ready to Assign cash accounts (not new income). */
  trackingInflows?: number;
  uncategorizedCount: number;
  /** Scheduled inflows in this month that are not yet on the ledger. */
  plannedIncome?: number;
  /** Scheduled outflows in this month that are not yet on the ledger. */
  plannedExpense?: number;
  groups: BudgetGroup[];
}

export interface BudgetGroup {
  groupName: string;
  assigned: number;
  activity: number;
  available: number;
  categories: BudgetCategoryRow[];
}

export interface BudgetCategoryRow {
  category: BudgetCategory;
  allocation: BudgetAllocation;
  leftover: number;
  assigned: number;
  moved: number;
  activity: number;
  available: number;
  upcoming: number;
}

export interface LedgerTransaction {
  id?: string;
  account_id: string;
  category_id: string | null;
  amount: number;
  date: string;
  payee?: string | null;
  memo?: string | null;
  transfer_account_id?: string | null;
  transfer_id?: string | null;
  cleared?: boolean;
}

export interface CashflowItem {
  id: string;
  scheduledId: string;
  date: string;
  payee: string;
  amount: number;
  categoryId: string | null;
  categoryName: string | null;
  accountId: string;
  accountName: string | null;
  kind: "income" | "expense" | "transfer";
  funded: boolean;
  shortfall: number;
}

export interface CashflowBucket {
  key: string;
  label: string;
  actualIn: number;
  actualOut: number;
  plannedIn: number;
  plannedOut: number;
}

export interface CashflowData {
  from: string;
  to: string;
  incomeUpcoming: number;
  expenseUpcoming: number;
  transferUpcoming: number;
  unfundedTotal: number;
  fundedCount: number;
  totalCount: number;
  items: CashflowItem[];
  byCategory: Array<{
    categoryId: string;
    categoryName: string;
    available: number;
    upcoming: number;
    funded: boolean;
    shortfall: number;
  }>;
  timeline: CashflowBucket[];
}

export interface WealthTotals {
  assets: number;
  liabilities: number;
  netWorth: number;
}

export interface WealthSnapshot extends WealthTotals {
  onBudget: WealthTotals;
  tracking: WealthTotals;
  history: Array<{ date: string; netWorth: number; assets: number; liabilities: number }>;
}

export interface CashflowSupervision {
  actualIncome: number;
  actualSpending: number;
  monthNet: number;
  projectedNet: number;
  paceProjectedNet: number;
  spendPacePerDay: number;
  unfundedTotal: number;
  readyToAssign: number;
  inTheBlack: boolean;
  tightOn: string | null;
  tightPayee: string | null;
  runway: Array<{ date: string; payee: string; amount: number; balance: number }>;
  nextPayday: string | null;
  lowBalance: boolean;
  overspentEnvelopes: Array<{ id: string; name: string; amount: number }>;
  threatenedGoals: Array<{ id: string; name: string; reason: string }>;
}

export interface CashflowOverview {
  budget: BudgetMonthData;
  cashflow: CashflowData;
  scheduled: ScheduledTransaction[];
  warning?: string;
  /** True when totals are placeholders (SQL/auth miss) — do not treat zeros as household truth. */
  degraded?: boolean;
  wealth: WealthSnapshot;
  supervision: CashflowSupervision;
}

export interface OcrReceiptResult {
  store_name: string;
  date: string;
  total: number;
  items: Array<{
    name: string;
    amount: number;
    category_hint: string;
  }>;
  receipt_url?: string;
  raw_text?: string;
}

export type BankScreenshotMatchStatus = "new" | "duplicate" | "skip";
export type BankScreenshotRowKind = "expense" | "income" | "spare_change";

export interface BankScreenshotOperation {
  date: string;
  amount: number;
  payee: string;
  memo?: string | null;
  direction?: "expense" | "income" | null;
  category_hint?: string | null;
  spare_change_amount?: number | null;
  failed?: boolean | null;
}

export interface BankScreenshotMatchedRow {
  id: string;
  date: string;
  amount: number;
  payee: string;
  memo?: string | null;
  category_id?: string | null;
  category_hint?: string | null;
  kind?: BankScreenshotRowKind;
  status: BankScreenshotMatchStatus;
  duplicate_of?: string | null;
  selected?: boolean;
}

export interface MonthlyReport {
  year: number;
  month: number;
  byCategory: Array<{
    categoryId: string;
    categoryName: string;
    groupName: string;
    allocated: number;
    spent: number;
    color: string;
  }>;
  byMember: Array<{
    userId: string;
    displayName: string;
    spent: number;
  }>;
  monthlyTrend: Array<{
    year: number;
    month: number;
    allocated: number;
    spent: number;
    income?: number;
  }>;
  /** Przychody w miesiącu (wpływy na konta w budżecie). */
  income?: number;
  /** Wydatki dzień po dniu i narastająco — do wykresu tempa. */
  daily?: Array<{ day: number; spent: number; cumulative: number }>;
  /** Liczba dni w miesiącu i który dzień jest dziś (0 = miesiąc w przyszłości / przeszłości). */
  daysInMonth?: number;
  today?: number;
}
