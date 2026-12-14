import { assertCents, sum, type Cents } from "./money.ts";

export interface Sale {
  price: Cents;
  etransfer: Cents;
  cash: Cents;
  depositApplied: Cents;
  tradeInValue: Cents;
  fees: Cents;
  shipping: Cents;
  otherCosts: Cents;
}

export interface ItemCosts {
  acquisition: Cents; // includes cost moved in from parts, less cost moved out
  repairs: Cents;
  expenses: Cents;
}

export function saleResult(sale: Sale, costs: ItemCosts) {
  Object.entries(sale).forEach(([k, v]) => assertCents(v, k));
  Object.entries(costs).forEach(([k, v]) => assertCents(v, k));
  const paid = sale.etransfer + sale.cash + sale.depositApplied + sale.tradeInValue;
  if (paid !== sale.price) {
    throw new Error(`Payments total ${paid} cents but the sale price is ${sale.price} cents`);
  }
  const grossProfit = sale.price - costs.acquisition;
  const netProfit =
    grossProfit - costs.repairs - costs.expenses - sale.fees - sale.shipping - sale.otherCosts;
  return { revenue: sale.price, cogs: costs.acquisition, grossProfit, netProfit };
}

export type Account = "bank" | "cash";
export interface Transaction {
  id: string;
  account: Account;
  amount: Cents; // positive is money in, negative is money out
}

export function balances(transactions: Transaction[]) {
  const seen = new Set<string>();
  for (const t of transactions) {
    if (seen.has(t.id)) throw new Error(`Duplicate transaction ${t.id}`);
    seen.add(t.id);
    assertCents(t.amount, "amount", true);
  }
  const of = (account: Account) =>
    sum(transactions.filter((t) => t.account === account).map((t) => t.amount));
  return { bank: of("bank"), cash: of("cash"), total: of("bank") + of("cash") };
}

export function transfer(id: string, from: Account, to: Account, amount: Cents): Transaction[] {
  assertCents(amount, "amount");
  if (from === to || amount === 0) throw new Error("A transfer needs two accounts and an amount");
  return [
    { id: `${id}-out`, account: from, amount: -amount },
    { id: `${id}-in`, account: to, amount },
  ];
}
