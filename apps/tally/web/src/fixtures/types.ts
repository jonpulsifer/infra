export type AccountKind =
  | 'chequing'
  | 'savings'
  | 'credit'
  | 'mortgage'
  | 'investment'
  | 'asset';

export type Account = {
  id: string;
  name: string;
  institution: string;
  kind: AccountKind;
  since: string;
};

export type Category = {
  id: string;
  name: string;
  parentId: string | null;
  flow: 'income' | 'expense' | 'transfer';
};

export type Transaction = {
  id: string;
  accountId: string;
  date: string;
  amount: number;
  descriptor: string;
  merchant: string;
  categoryId: string;
  tags: string[];
  transferId: string | null;
  source: 'rule' | 'model' | 'manual';
  confidence: number | null;
  batchId: string;
  fitid?: string | null;
  pending?: boolean;
};

export type Position = {
  symbol: string;
  name: string;
  quantity: number;
  price: number;
  marketValue: number;
  bookCost: number;
};

export type HoldingSnapshot = {
  accountId: string;
  date: string;
  positions: Position[];
  total: number;
  origin: 'statement-pdf' | 'export';
};

export type Valuation = {
  accountId: string;
  date: string;
  value: number;
  source: 'purchase' | 'assessment' | 'estimate';
};

export type BalanceAssertion = {
  accountId: string;
  date: string;
  balance: number;
  ok: boolean;
  origin?: string;
};

export type ImportBatch = {
  id: string;
  importedAt: string;
  files: number;
  rows: number;
  note: string;
};

export type Rule = {
  id: string;
  match: string;
  categoryId: string;
  merchant: string;
  createdFrom: 'correction' | 'seed' | 'model';
  hits: number;
  accountId?: string | null;
};

export type PreviewFile = {
  name: string;
  format: 'csv' | 'qfx' | 'ofx' | 'pdf' | 'xlsx';
  institution: string;
  accountId: string | null;
  rows: number;
  from: string;
  to: string;
  pages?: number;
  scanned?: boolean;
  needsAccount?: boolean;
  accountKind?: AccountKind | null;
};

export type Finding =
  | {
      kind: 'duplicate';
      id: string;
      transactionId: string;
      matchesId: string;
      reason: string;
      tier?: 'fitid' | 'fuzzy';
    }
  | {
      kind: 'missing-period';
      id: string;
      accountId: string;
      from: string;
      to: string;
      expectedBalance: number;
      actualBalance: number;
    }
  | {
      kind: 'transfer';
      id: string;
      outId: string;
      inId: string;
      daysApart: number;
      auto?: boolean;
    }
  | {
      kind: 'low-confidence';
      id: string;
      transactionId: string;
      suggestedCategoryId: string;
      confidence: number;
    };

export type ImportPreview = {
  id: string;
  files: PreviewFile[];
  newTransactions: Transaction[];
  findings: Finding[];
  outboundStrings: string[];
  rulesHit: number;
  modelCalls: number;
  holdings?: HoldingSnapshot[];
  assertions?: BalanceAssertion[];
};

export type Ledger = {
  owner: string;
  viewers: string[];
  accounts: Account[];
  categories: Category[];
  transactions: Transaction[];
  holdings: HoldingSnapshot[];
  valuations: Valuation[];
  assertions: BalanceAssertion[];
  batches: ImportBatch[];
  rules: Rule[];
  asOf: string;
};
