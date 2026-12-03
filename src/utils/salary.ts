// Types and helpers shared by the staff and admin salary panels.
export interface SalaryMonth {
  month: string; // YYYY-MM
  complete: boolean;
  upTo: string;
  dueDate: string;
  daysInMonth: number;
  daily: number;
  presentDays: number;
  halfDays: number;
  weeklyOffPaidDays: number;
  working: number;
  offAmount: number;
  gross: number;
  fromCalculation: boolean;
  taken: number;
  requestable: number;
  settlementDue: number;
  settlementStatus: string | null;
  monthlySalary?: number;
  days?: string; // one letter per day: P H A - W O .
  absentDays?: number;
  unmarkedDays?: number;
  weeklyOffDays?: number;
  calculation?: SalaryCalculation | null;
}

/** Calculate Salary result for a month (admin overview only). */
export interface SalaryCalculation {
  monthlySalary: number;
  dailySalary: number;
  presentDays: number;
  halfDays: number;
  absentDays: number;
  weeklyOffPaidDays: number;
  weeklyOffUnpaidDays: number;
  presentDaysSalary: number;
  halfDaysSalary: number;
  weeklyOffPaidAmount: number;
  totalEarnedSalary: number;
  additions: { description: string; amount: number }[];
  deductions: { description: string; amount: number }[];
  finalSalary: number;
  calculatedAt: string | null;
}

export interface SalarySummary {
  configured: boolean;
  monthlySalary: number;
  holdDays: number;
  dailyRate: number;
  months: SalaryMonth[];
  hold: number;
  pending: number;
  requestable: number;
  available: number;
}

export interface BankAccount {
  id: string;
  userId: number;
  accountNumber: string; // masked for staff, full for admin
  last4: string;
  holderName: string;
  mobile: string;
  ifsc: string;
  upiId: string;
  bankName: string;
  branch: string;
  verified: boolean;
  verifiedAt: string | null;
  createdAt: string;
}

export type SalaryRequestStatus = 'pending' | 'processing' | 'paid' | 'failed' | 'rejected' | 'cancelled';

export interface SalaryRequest {
  id: string;
  userId: number;
  userName: string;
  amount: number;
  paidAmount?: number;
  accountId: string;
  accountLast4?: string;
  account?: BankAccount | null;
  note: string;
  status: SalaryRequestStatus;
  createdAt: string;
  decidedAt?: string;
  decidedByName?: string;
  paidAt?: string;
  mode?: string;
  utr?: string;
  reason?: string;
  failureReason?: string;
  payoutId?: string;
  allocations: { month: string; amount: number }[];
  limitNow?: number;
  earnedWorking?: number;
  takenUnpaid?: number;
}

export interface SalarySettlement {
  id: string;
  userId: number;
  userName: string;
  month: string;
  gross: number;
  advances: number;
  amount: number;
  dueDate: string;
  status: 'processing' | 'paid' | 'failed';
  mode?: string;
  utr?: string;
  paidAt?: string;
  payoutId?: string;
  accountLast4?: string;
  failureReason?: string;
}

/** ₹ with Indian grouping, no decimals: 142300 → "₹1,42,300" */
export const inr = (n: number) => `₹${Math.round(n || 0).toLocaleString('en-IN')}`;

/** "2026-12" → "December 2026" (or Hindi) */
export const monthLabel = (ym: string, locale = 'en-IN', short = false) => {
  const [y, m] = ym.split('-').map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString(locale, { month: short ? 'short' : 'long', year: 'numeric' });
};

/** "2026-12-10" → "10 Dec" */
export const dayLabel = (date: string, locale = 'en-IN') =>
  new Date(`${date.slice(0, 10)}T00:00:00`).toLocaleDateString(locale, { day: 'numeric', month: 'short' });

export const PAY_MODE_LABEL: Record<string, string> = { bank: 'Bank transfer', upi: 'UPI', cash: 'Cash', imps: 'IMPS', neft: 'NEFT', none: '—' };
