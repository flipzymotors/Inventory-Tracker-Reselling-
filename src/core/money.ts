// All money is held as whole cents so that totals never drift.
export type Cents = number;

export function assertCents(value: Cents, name: string, allowNegative = false): void {
  if (!Number.isSafeInteger(value) || (!allowNegative && value < 0)) {
    throw new Error(`${name} must be ${allowNegative ? "a" : "a non-negative"} whole number of cents`);
  }
}

export function parseMoney(text: string): Cents {
  const match = /^\$?(\d+)(?:\.(\d{1,2}))?$/.exec(text.trim().replace(/,/g, ""));
  if (!match) throw new Error(`Not a valid amount: "${text}"`);
  const cents = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  assertCents(cents, "amount");
  return cents;
}

export const sum = (values: Cents[]): Cents => values.reduce((a, b) => a + b, 0);
