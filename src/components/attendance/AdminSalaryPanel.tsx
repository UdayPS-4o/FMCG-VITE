import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { attendanceApi } from '../../utils/attendance';
import {
  BankAccount, SalaryMonth, SalaryRequest, SalarySettlement, inr, monthLabel, dayLabel, PAY_MODE_LABEL,
} from '../../utils/salary';
import { PulseLoadAnimation } from '../ui/loading';

interface StaffRow {
  userId: number;
  name: string;
  isAdmin: boolean;
  monthlySalary: number;
  available: number;
  hold: number;
  dailyRate: number;
  months: SalaryMonth[];
  accounts: BankAccount[];
}

interface DueRow {
  userId: number;
  userName: string;
  month: string;
  dueDate: string;
  gross: number;
  advances: number;
  amount: number;
  negative: boolean;
  fromCalculation: boolean;
  lastAttemptFailed: boolean;
  account: BankAccount | null;
  breakdown?: SalaryMonth;
}

interface Overview {
  today: string;
  startMonth: string;
  payout: { provider: string; automatic: boolean; testMode: boolean; misconfigured: boolean };
  staff: StaffRow[];
  requests: SalaryRequest[];
  due: DueRow[];
  settlements: SalarySettlement[];
}

type PayTarget =
  | { kind: 'request'; request: SalaryRequest }
  | { kind: 'settlement'; due: DueRow };

const STATUS_CLS: Record<string, string> = {
  pending: 'bg-yellow-100 text-yellow-800 dark:bg-yellow-900/40 dark:text-yellow-300',
  processing: 'bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300',
  paid: 'bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300',
  failed: 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300',
  rejected: 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300',
  cancelled: 'bg-gray-100 text-gray-600 dark:bg-gray-700 dark:text-gray-300',
};
const STATUS_LABEL: Record<string, string> = {
  pending: 'Waiting', processing: 'Sending', paid: 'Paid', failed: 'Failed', rejected: 'Rejected', cancelled: 'Cancelled',
};

const th = 'px-3 py-2 text-left text-xs font-medium text-gray-500 dark:text-gray-400 whitespace-nowrap';
const td = 'px-3 py-2.5 text-sm text-gray-900 dark:text-white align-top';
const btn = 'px-3 py-1.5 rounded-lg text-xs font-medium border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700 disabled:opacity-40';
const btnPrimary = 'px-3 py-1.5 rounded-lg text-xs font-medium bg-gray-900 dark:bg-white text-white dark:text-gray-900 hover:opacity-90 disabled:opacity-40';
const input = 'w-full rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 px-3 py-2 text-sm text-gray-900 dark:text-white';

/** Popup: how a month's final salary was worked out. */
const BreakdownDialog: React.FC<{ due: DueRow; onClose: () => void }> = ({ due, onClose }) => {
  const m = due.breakdown;
  const c = m?.calculation;
  const money = (n: number) => `₹${(Math.round((n || 0) * 100) / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
  const Row = ({ label, sub, value, strong, tone }: { label: string; sub?: string; value: string; strong?: boolean; tone?: 'plus' | 'minus' }) => (
    <div className={`flex items-start justify-between gap-3 py-1.5 ${strong ? 'font-semibold text-gray-900 dark:text-white' : 'text-gray-700 dark:text-gray-200'}`}>
      <div>{label}{sub && <div className="text-xs font-normal text-gray-500 dark:text-gray-400">{sub}</div>}</div>
      <div className={`whitespace-nowrap ${tone === 'plus' ? 'text-green-700 dark:text-green-400' : tone === 'minus' ? 'text-red-600 dark:text-red-400' : ''}`}>{value}</div>
    </div>
  );
  const Hr = () => <div className="border-t border-dashed border-gray-200 dark:border-gray-700 my-1" />;
  const Chip = ({ n, label, cls }: { n: number; label: string; cls: string }) => (
    <div className={`rounded-lg px-2 py-2 text-center ${cls}`}><div className="text-lg font-semibold">{n}</div><div className="text-[11px]">{label}</div></div>
  );

  return (
    <div className="fixed inset-0 z-[99999] bg-black/50 flex items-center justify-center p-4" onClick={onClose}>
      <div className="w-full max-w-md rounded-xl bg-white dark:bg-gray-800 p-5 shadow-xl max-h-[90vh] overflow-auto text-sm" onClick={e => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-2">
          <div>
            <h4 className="text-base font-semibold text-gray-900 dark:text-white">{due.userName}</h4>
            <div className="text-xs text-gray-500 dark:text-gray-400">
              {monthLabel(due.month)} salary · {c ? 'from Calculate Salary' : 'from attendance'}
            </div>
          </div>
          <button className="text-gray-400 hover:text-gray-600 text-xl leading-none" onClick={onClose} aria-label="Close">×</button>
        </div>

        {!m ? (
          <p className="mt-4 text-gray-500">Details not available. Reload the page and try again.</p>
        ) : (
          <>
            <div className="grid grid-cols-4 gap-2 mt-4">
              <Chip n={c ? c.presentDays : m.presentDays} label="Present" cls="bg-green-50 text-green-800 dark:bg-green-900/30 dark:text-green-300" />
              <Chip n={c ? c.halfDays : m.halfDays} label="Half day" cls="bg-yellow-50 text-yellow-800 dark:bg-yellow-900/30 dark:text-yellow-300" />
              <Chip n={c ? c.absentDays : (m.absentDays ?? 0) + (m.unmarkedDays ?? 0)} label={c ? 'Absent' : 'Absent / not marked'} cls="bg-red-50 text-red-700 dark:bg-red-900/30 dark:text-red-300" />
              <Chip n={c ? c.weeklyOffPaidDays + c.weeklyOffUnpaidDays : (m.weeklyOffDays ?? 0)} label="Weekly off" cls="bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-200" />
            </div>

            <div className="mt-4 rounded-lg border border-gray-200 dark:border-gray-700 px-3 py-2">
              <Row label="Monthly salary" value={money(c ? c.monthlySalary : (m.monthlySalary ?? m.daily * m.daysInMonth))} />
              <Row label="Per day" sub={`monthly salary ÷ ${m.daysInMonth} days`} value={money(c ? c.dailySalary : m.daily)} />
              <Hr />
              {c ? (
                <>
                  <Row label="Present days" sub={`${c.presentDays} × ${money(c.dailySalary)}`} value={money(c.presentDaysSalary)} />
                  {c.halfDays > 0 && <Row label="Half days" sub={`${c.halfDays} × ½ day`} value={money(c.halfDaysSalary)} />}
                  <Row label="Paid weekly offs" sub={`${c.weeklyOffPaidDays} paid, ${c.weeklyOffUnpaidDays} unpaid`} value={money(c.weeklyOffPaidAmount)} />
                  <Hr />
                  <Row label="Earned" value={money(c.totalEarnedSalary)} strong />
                  {c.additions.map((a, i) => <Row key={`a${i}`} label={a.description || 'Addition'} value={`+ ${money(a.amount)}`} tone="plus" />)}
                  {c.deductions.map((a, i) => <Row key={`d${i}`} label={a.description || 'Deduction'} value={`− ${money(a.amount)}`} tone="minus" />)}
                </>
              ) : (
                <>
                  <Row label="Present days" sub={`${m.presentDays} × ${money(m.daily)}`} value={money(m.presentDays * m.daily)} />
                  {m.halfDays > 0 && <Row label="Half days" sub={`${m.halfDays} × ½ × ${money(m.daily)}`} value={money(m.halfDays * 0.5 * m.daily)} />}
                  <Row label="Paid weekly offs" sub={`${m.weeklyOffPaidDays} of ${m.weeklyOffDays ?? 0} (only weeks with full attendance)`} value={money(m.offAmount)} />
                </>
              )}
              <Hr />
              <Row label="Final salary" value={money(due.gross)} strong />
              <Row label="Advances already paid" value={`− ${money(due.advances)}`} tone="minus" />
              <Hr />
              <Row label="To pay" sub={`due ${dayLabel(due.dueDate)}`} value={inr(due.amount)} strong />
            </div>

            <p className="mt-3 text-xs text-gray-500 dark:text-gray-400">
              {c
                ? `Calculated${c.calculatedAt ? ` on ${dayLabel(c.calculatedAt)}` : ''} in Calculate Salary. Change it there and this updates.`
                : 'Calculate Salary has not been run for this month, so this is worked out from attendance. Run Calculate Salary to add bonuses or deductions.'}
            </p>
          </>
        )}
        <button className={`${btn} w-full mt-4 py-2`} onClick={onClose}>Close</button>
      </div>
    </div>
  );
};

const AdminSalaryPanel: React.FC<{
  onToast: (message: string, type: 'success' | 'error') => void;
  onPendingChange?: (n: number) => void;
}> = ({ onToast, onPendingChange }) => {
  const [data, setData] = useState<Overview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [pay, setPay] = useState<PayTarget | null>(null);
  const [busy, setBusy] = useState(false);
  const [payAmount, setPayAmount] = useState('');
  const [payMode, setPayMode] = useState('bank');
  const [utr, setUtr] = useState('');
  const [editSalary, setEditSalary] = useState<{ userId: number; value: string } | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [breakdown, setBreakdown] = useState<DueRow | null>(null);

  const load = useCallback(async () => {
    setError('');
    try {
      const d = await attendanceApi<Overview>('/api/salary/admin/overview');
      setData(d);
      onPendingChange?.(d.requests.filter(r => r.status === 'pending').length);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [onPendingChange]);

  useEffect(() => { load(); }, [load]);

  const currentMonth = data?.today.slice(0, 7) || '';
  const openRequests = useMemo(() => (data?.requests || []).filter(r => ['pending', 'failed', 'processing'].includes(r.status)), [data]);
  const doneRequests = useMemo(() => (data?.requests || []).filter(r => !['pending', 'failed', 'processing'].includes(r.status)), [data]);

  if (loading) {
    return <div className="text-center py-10"><PulseLoadAnimation size="md" /><p className="text-gray-500 mt-3">Loading salary…</p></div>;
  }
  if (error || !data) {
    return (
      <div className="text-center py-10">
        <p className="text-red-600">Couldn't load salary: {error}</p>
        <button className={`${btn} mt-3`} onClick={() => { setLoading(true); load(); }}>Try again</button>
      </div>
    );
  }

  const auto = data.payout.automatic;
  const pendingSum = data.requests.filter(r => r.status === 'pending').reduce((s, r) => s + r.amount, 0);
  const advancesThisMonth = data.requests
    .filter(r => (r.status === 'paid' || r.status === 'processing') && (r.paidAt || r.decidedAt || '').slice(0, 7) === currentMonth)
    .reduce((s, r) => s + (r.paidAmount || 0), 0);
  const dueTotal = data.due.reduce((s, d) => s + d.amount, 0);

  const openPay = (target: PayTarget) => {
    setPay(target);
    setPayMode('bank');
    setUtr('');
    if (target.kind === 'request') {
      const limit = target.request.limitNow ?? target.request.amount;
      setPayAmount(String(Math.min(target.request.amount, limit)));
    }
  };

  const doPay = async () => {
    if (!pay) return;
    setBusy(true);
    try {
      const manual = auto ? {} : { mode: payMode, utr };
      if (pay.kind === 'request') {
        const r = await attendanceApi<{ request: SalaryRequest }>(`/api/salary/admin/requests/${pay.request.id}/pay`, 'POST', { amount: Number(payAmount), ...manual });
        onToast(r.request.status === 'paid' ? `Paid ${inr(r.request.paidAmount || 0)} to ${r.request.userName}` : `Sending ${inr(r.request.paidAmount || 0)} to ${r.request.userName}`, 'success');
      } else {
        const r = await attendanceApi<{ settlement: SalarySettlement }>('/api/salary/admin/settlements/pay', 'POST', { userId: pay.due.userId, month: pay.due.month, ...manual });
        onToast(r.settlement.status === 'paid' ? `${pay.due.userName}'s ${monthLabel(pay.due.month)} salary paid` : `Sending ${pay.due.userName}'s salary`, 'success');
      }
      setPay(null);
    } catch (e) {
      onToast(e instanceof Error ? e.message : String(e), 'error');
    } finally {
      setBusy(false);
      load();
    }
  };

  const reject = async (r: SalaryRequest) => {
    const reason = window.prompt(`Reject ${r.userName}'s request for ${inr(r.amount)}? Reason (optional):`, '');
    if (reason === null) return;
    try {
      await attendanceApi(`/api/salary/admin/requests/${r.id}/reject`, 'POST', { reason });
      onToast('Request rejected', 'success');
      load();
    } catch (e) {
      onToast(e instanceof Error ? e.message : String(e), 'error');
    }
  };

  const refresh = async (payoutId?: string) => {
    if (!payoutId) return;
    try {
      const r = await attendanceApi<{ status: string }>('/api/salary/admin/payouts/refresh', 'POST', { payoutId });
      onToast(`Status: ${STATUS_LABEL[r.status] || r.status}`, 'success');
      load();
    } catch (e) {
      onToast(e instanceof Error ? e.message : String(e), 'error');
    }
  };

  const payAll = async () => {
    if (!window.confirm(`Send ${inr(dueTotal)} to ${data.due.filter(d => d.amount > 0).length} staff now?`)) return;
    setBusy(true);
    try {
      const r = await attendanceApi<{ results: { status: string; userName: string; reason: string }[] }>('/api/salary/admin/settlements/pay-all', 'POST', {});
      const bad = r.results.filter(x => x.status === 'failed' || x.status === 'skipped');
      onToast(bad.length ? `${r.results.length - bad.length} sent, ${bad.length} not sent: ${bad.map(b => b.userName).join(', ')}` : 'All salaries sent', bad.length ? 'error' : 'success');
    } catch (e) {
      onToast(e instanceof Error ? e.message : String(e), 'error');
    } finally {
      setBusy(false);
      load();
    }
  };

  const saveSalary = async () => {
    if (!editSalary) return;
    try {
      await attendanceApi(`/api/salary/admin/profiles/${editSalary.userId}`, 'PUT', { monthlySalary: Number(editSalary.value) });
      setEditSalary(null);
      onToast('Monthly salary saved', 'success');
      load();
    } catch (e) {
      onToast(e instanceof Error ? e.message : String(e), 'error');
    }
  };

  const verify = async (a: BankAccount) => {
    try {
      await attendanceApi(`/api/salary/admin/accounts/${a.id}/verify`, 'POST', {});
      onToast('Account marked as checked', 'success');
      load();
    } catch (e) {
      onToast(e instanceof Error ? e.message : String(e), 'error');
    }
  };

  const copy = (text: string) => {
    navigator.clipboard?.writeText(text).then(() => onToast('Copied', 'success')).catch(() => {});
  };

  // ─── pay dialog ────────────────────────────────────────────────────────────
  const payAccount = pay ? (pay.kind === 'request' ? pay.request.account || null : pay.due.account) : null;
  const payValue = pay ? (pay.kind === 'request' ? Number(payAmount) : pay.due.amount) : 0;
  const payLimit = pay?.kind === 'request' ? Math.min(pay.request.amount, pay.request.limitNow ?? pay.request.amount) : payValue;
  const payName = pay ? (pay.kind === 'request' ? pay.request.userName : pay.due.userName) : '';
  const manualOk = auto || payMode === 'cash' || utr.trim().length >= 4;
  const payOk = payValue > 0 && payValue <= payLimit && manualOk && (!auto || !!payAccount) && (pay?.kind !== 'request' || !!payAccount);
  const upiLink = payAccount?.upiId
    ? `upi://pay?pa=${encodeURIComponent(payAccount.upiId)}&pn=${encodeURIComponent(payAccount.holderName)}&am=${payValue}&cu=INR&tn=${encodeURIComponent('Salary')}`
    : '';

  return (
    <div className="space-y-6">
      {/* Payout mode */}
      {auto ? (
        <div className={`rounded-lg px-4 py-3 text-sm ${data.payout.testMode ? 'bg-amber-50 text-amber-800 dark:bg-amber-900/20 dark:text-amber-300' : 'bg-green-50 text-green-800 dark:bg-green-900/20 dark:text-green-300'}`}>
          {data.payout.testMode
            ? 'Automatic payouts are on in TEST mode (RazorpayX test keys). No real money moves.'
            : 'Automatic payouts are on. "Approve and pay" sends money by IMPS straight away.'}
        </div>
      ) : (
        <div className="rounded-lg px-4 py-3 text-sm bg-gray-50 text-gray-700 dark:bg-gray-700/40 dark:text-gray-300">
          Manual payouts: pay from your bank or UPI app, then enter the UTR here.
          {data.payout.misconfigured && <span className="block text-red-600 dark:text-red-400 mt-1">PAYOUT_PROVIDER is set to razorpayx but the RazorpayX keys are missing in server/.env.</span>}
        </div>
      )}

      {/* Totals */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="rounded-lg bg-gray-50 dark:bg-gray-700/40 p-3">
          <div className="text-xs text-gray-500 dark:text-gray-400">Waiting requests</div>
          <div className="text-xl font-semibold text-gray-900 dark:text-white">{data.requests.filter(r => r.status === 'pending').length} · {inr(pendingSum)}</div>
        </div>
        <div className="rounded-lg bg-gray-50 dark:bg-gray-700/40 p-3">
          <div className="text-xs text-gray-500 dark:text-gray-400">Advances paid in {monthLabel(currentMonth, 'en-IN', true)}</div>
          <div className="text-xl font-semibold text-gray-900 dark:text-white">{inr(advancesThisMonth)}</div>
        </div>
        <div className="rounded-lg bg-gray-50 dark:bg-gray-700/40 p-3">
          <div className="text-xs text-gray-500 dark:text-gray-400">Monthly salary due</div>
          <div className="text-xl font-semibold text-gray-900 dark:text-white">{inr(dueTotal)}</div>
        </div>
      </div>

      {/* Requests */}
      <section>
        <h3 className="text-base font-semibold text-gray-900 dark:text-white mb-2">Payment requests</h3>
        <div className="overflow-x-auto rounded-lg border border-gray-200 dark:border-gray-700">
          <table className="min-w-full divide-y divide-gray-200 dark:divide-gray-700">
            <thead className="bg-gray-50 dark:bg-gray-800">
              <tr><th className={th}>Staff</th><th className={th}>Asked</th><th className={th}>Earned / taken / limit now</th><th className={th}>Account</th><th className={th}>Status</th><th className={th} /></tr>
            </thead>
            <tbody className="divide-y divide-gray-100 dark:divide-gray-700">
              {[...openRequests, ...(showAll ? doneRequests : doneRequests.slice(0, 10))].map(r => {
                const open = r.status === 'pending' || r.status === 'failed';
                const over = open && r.limitNow !== undefined && r.limitNow < r.amount;
                return (
                  <tr key={r.id}>
                    <td className={td}>
                      <div className="font-medium">{r.userName}</div>
                      <div className="text-xs text-gray-500">{dayLabel(r.createdAt)}{r.note ? ` · ${r.note}` : ''}</div>
                    </td>
                    <td className={td}>
                      {inr(r.amount)}
                      {r.paidAmount !== undefined && r.paidAmount !== r.amount && <div className="text-xs text-gray-500">paid {inr(r.paidAmount)}</div>}
                      {over && <div className="text-xs text-red-600 dark:text-red-400">over limit now</div>}
                    </td>
                    <td className={`${td} text-xs text-gray-600 dark:text-gray-300`}>
                      {open ? `${inr(r.earnedWorking || 0)} / ${inr(r.takenUnpaid || 0)} / ${inr(r.limitNow || 0)}` : '—'}
                    </td>
                    <td className={`${td} text-xs`}>
                      {r.account ? (
                        <>
                          <div>{r.account.bankName || r.account.ifsc} ••••{r.account.last4}</div>
                          <div className={r.account.verified ? 'text-green-700 dark:text-green-400' : 'text-amber-700 dark:text-amber-400'}>{r.account.verified ? 'Checked' : 'New account'}</div>
                        </>
                      ) : '—'}
                    </td>
                    <td className={td}>
                      <span className={`text-[11px] px-2 py-0.5 rounded-full ${STATUS_CLS[r.status]}`}>{STATUS_LABEL[r.status]}</span>
                      {r.utr && <div className="text-xs text-gray-500 mt-1">UTR {r.utr}</div>}
                      {(r.reason || r.failureReason) && <div className="text-xs text-red-600 dark:text-red-400 mt-1 max-w-[180px]">{r.reason || r.failureReason}</div>}
                    </td>
                    <td className={`${td} text-right whitespace-nowrap`}>
                      {open && (
                        <>
                          <button className={btn} onClick={() => reject(r)}>Reject</button>{' '}
                          <button className={btnPrimary} disabled={(r.limitNow ?? 0) <= 0} onClick={() => openPay({ kind: 'request', request: r })}>
                            {over ? `Pay ${inr(r.limitNow || 0)}` : r.status === 'failed' ? 'Retry pay' : 'Approve and pay'}
                          </button>
                        </>
                      )}
                      {r.status === 'processing' && auto && <button className={btn} onClick={() => refresh(r.payoutId)}>Check status</button>}
                    </td>
                  </tr>
                );
              })}
              {data.requests.length === 0 && (
                <tr><td className={`${td} text-center text-gray-500`} colSpan={6}>No requests yet</td></tr>
              )}
            </tbody>
          </table>
        </div>
        {doneRequests.length > 10 && (
          <button className="mt-2 text-xs text-blue-600 dark:text-blue-400" onClick={() => setShowAll(v => !v)}>{showAll ? 'Show fewer' : `Show all ${doneRequests.length}`}</button>
        )}
      </section>

      {/* Monthly salary due */}
      <section>
        <div className="flex items-center justify-between mb-2">
          <h3 className="text-base font-semibold text-gray-900 dark:text-white">Monthly salary due</h3>
          {auto && data.due.some(d => d.amount > 0) && (
            <button className={btnPrimary} disabled={busy} onClick={payAll}>Pay all {inr(dueTotal)}</button>
          )}
        </div>
        <div className="overflow-x-auto rounded-lg border border-gray-200 dark:border-gray-700">
          <table className="min-w-full divide-y divide-gray-200 dark:divide-gray-700">
            <thead className="bg-gray-50 dark:bg-gray-800">
              <tr><th className={th}>Staff</th><th className={th}>Month</th><th className={th}>Final salary</th><th className={th}>Advances</th><th className={th}>To pay</th><th className={th}>Account</th><th className={th} /></tr>
            </thead>
            <tbody className="divide-y divide-gray-100 dark:divide-gray-700">
              {data.due.map(d => (
                <tr key={`${d.userId}-${d.month}`}>
                  <td className={`${td} font-medium`}>{d.userName}</td>
                  <td className={td}>{monthLabel(d.month, 'en-IN', true)}<div className="text-xs text-gray-500">due {dayLabel(d.dueDate)}</div></td>
                  <td className={td}>
                    <button className="text-left group" onClick={() => setBreakdown(d)} title="See how this was calculated">
                      <span className="underline decoration-dotted underline-offset-4 group-hover:text-blue-600 dark:group-hover:text-blue-400">{inr(d.gross)}</span>
                      <div className="text-xs text-gray-500">{d.fromCalculation ? 'from Calculate Salary' : 'from attendance'}</div>
                    </button>
                  </td>
                  <td className={td}>−{inr(d.advances)}</td>
                  <td className={`${td} font-semibold`}>
                    {inr(d.amount)}
                    {d.negative && <div className="text-xs text-red-600">advances were more than salary</div>}
                    {d.lastAttemptFailed && <div className="text-xs text-red-600">last payment failed</div>}
                  </td>
                  <td className={`${td} text-xs`}>{d.account ? `${d.account.bankName || d.account.ifsc} ••••${d.account.last4}` : <span className="text-amber-700 dark:text-amber-400">No account</span>}</td>
                  <td className={`${td} text-right`}>
                    <button className={btnPrimary} disabled={busy || (auto && d.amount > 0 && !d.account)} onClick={() => openPay({ kind: 'settlement', due: d })}>
                      {d.amount > 0 ? (auto ? 'Pay' : 'Mark paid') : 'Close month'}
                    </button>
                  </td>
                </tr>
              ))}
              {data.due.length === 0 && <tr><td className={`${td} text-center text-gray-500`} colSpan={7}>Nothing due</td></tr>}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-gray-500 mt-1">
          Final salary uses Calculate Salary for that month when it has been run (with additions and deductions); otherwise it is worked out from attendance. Tracking started {monthLabel(data.startMonth)}.
        </p>
      </section>

      {/* Staff salary and accounts */}
      <section>
        <h3 className="text-base font-semibold text-gray-900 dark:text-white mb-2">Staff salary and bank accounts</h3>
        <div className="overflow-x-auto rounded-lg border border-gray-200 dark:border-gray-700">
          <table className="min-w-full divide-y divide-gray-200 dark:divide-gray-700">
            <thead className="bg-gray-50 dark:bg-gray-800">
              <tr><th className={th}>Staff</th><th className={th}>Monthly salary</th><th className={th}>Can request now</th><th className={th}>Bank accounts</th></tr>
            </thead>
            <tbody className="divide-y divide-gray-100 dark:divide-gray-700">
              {data.staff.filter(s => !s.isAdmin || s.monthlySalary > 0).map(s => (
                <tr key={s.userId}>
                  <td className={`${td} font-medium`}>{s.name}</td>
                  <td className={td}>
                    {editSalary?.userId === s.userId ? (
                      <div className="flex gap-1">
                        <input className={`${input} w-28`} inputMode="numeric" autoFocus value={editSalary.value}
                          onChange={e => setEditSalary({ userId: s.userId, value: e.target.value.replace(/[^\d.]/g, '') })}
                          onKeyDown={e => { if (e.key === 'Enter') saveSalary(); if (e.key === 'Escape') setEditSalary(null); }} />
                        <button className={btnPrimary} onClick={saveSalary}>Save</button>
                      </div>
                    ) : (
                      <button className="hover:underline" onClick={() => setEditSalary({ userId: s.userId, value: s.monthlySalary ? String(s.monthlySalary) : '' })}>
                        {s.monthlySalary ? inr(s.monthlySalary) : <span className="text-amber-700 dark:text-amber-400">Set salary</span>}
                      </button>
                    )}
                  </td>
                  <td className={td}>{s.monthlySalary ? inr(s.available) : '—'}</td>
                  <td className={`${td} text-xs`}>
                    {s.accounts.length === 0 ? <span className="text-gray-500">None</span> : s.accounts.map(a => (
                      <div key={a.id} className="flex items-center gap-2 py-0.5">
                        <span>{a.bankName || a.ifsc} {a.accountNumber} · {a.holderName} · {a.ifsc}</span>
                        {a.verified
                          ? <span className="text-green-700 dark:text-green-400">Checked</span>
                          : <button className={btn} onClick={() => verify(a)}>Mark checked</button>}
                      </div>
                    ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Paid months */}
      {data.settlements.length > 0 && (
        <section>
          <h3 className="text-base font-semibold text-gray-900 dark:text-white mb-2">Monthly salary paid</h3>
          <div className="overflow-x-auto rounded-lg border border-gray-200 dark:border-gray-700">
            <table className="min-w-full divide-y divide-gray-200 dark:divide-gray-700">
              <thead className="bg-gray-50 dark:bg-gray-800">
                <tr><th className={th}>Staff</th><th className={th}>Month</th><th className={th}>Paid</th><th className={th}>How</th><th className={th}>Status</th><th className={th} /></tr>
              </thead>
              <tbody className="divide-y divide-gray-100 dark:divide-gray-700">
                {data.settlements.map(s => (
                  <tr key={s.id}>
                    <td className={td}>{s.userName}</td>
                    <td className={td}>{monthLabel(s.month, 'en-IN', true)}</td>
                    <td className={td}>{inr(s.amount)}<div className="text-xs text-gray-500">{inr(s.gross)} − {inr(s.advances)}</div></td>
                    <td className={`${td} text-xs`}>{PAY_MODE_LABEL[s.mode || ''] || s.mode || '—'}{s.utr ? ` · ${s.utr}` : ''}{s.paidAt ? <div className="text-gray-500">{dayLabel(s.paidAt)}</div> : null}</td>
                    <td className={td}>
                      <span className={`text-[11px] px-2 py-0.5 rounded-full ${STATUS_CLS[s.status]}`}>{STATUS_LABEL[s.status]}</span>
                      {s.failureReason && <div className="text-xs text-red-600 mt-1">{s.failureReason}</div>}
                    </td>
                    <td className={`${td} text-right`}>{s.status === 'processing' && auto && <button className={btn} onClick={() => refresh(s.payoutId)}>Check status</button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {breakdown && <BreakdownDialog due={breakdown} onClose={() => setBreakdown(null)} />}

      {/* Pay dialog */}
      {pay && (
        <div className="fixed inset-0 z-[99999] bg-black/50 flex items-center justify-center p-4" onClick={() => !busy && setPay(null)}>
          <div className="w-full max-w-md rounded-xl bg-white dark:bg-gray-800 p-5 shadow-xl max-h-[90vh] overflow-auto" onClick={e => e.stopPropagation()}>
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-lg font-semibold text-gray-900 dark:text-white">Pay {payName}</h3>
                <p className="text-xs text-gray-500 dark:text-gray-400">
                  {pay.kind === 'request'
                    ? `Asked ${inr(pay.request.amount)} on ${dayLabel(pay.request.createdAt)} · limit now ${inr(pay.request.limitNow ?? 0)}`
                    : `${monthLabel(pay.due.month)} salary: ${inr(pay.due.gross)} − advances ${inr(pay.due.advances)}`}
                </p>
              </div>
              {payAccount && (
                <span className={`text-[11px] px-2 py-0.5 rounded-full whitespace-nowrap ${payAccount.verified ? STATUS_CLS.paid : STATUS_CLS.pending}`}>
                  {payAccount.verified ? 'Account checked' : 'New account'}
                </span>
              )}
            </div>

            {payAccount ? (
              <div className="mt-3 rounded-lg bg-gray-50 dark:bg-gray-700/40 p-3 text-sm space-y-1">
                {[
                  ['Account no.', payAccount.accountNumber],
                  ['Name', payAccount.holderName],
                  ['IFSC', payAccount.ifsc],
                  ['Bank', `${payAccount.bankName}${payAccount.branch ? ` · ${payAccount.branch}` : ''}`],
                  ['Mobile', payAccount.mobile],
                  ...(payAccount.upiId ? [['UPI', payAccount.upiId]] : []),
                ].map(([k, v]) => (
                  <div key={k} className="flex justify-between gap-3">
                    <span className="text-gray-500 dark:text-gray-400">{k}</span>
                    <button className="text-right text-gray-900 dark:text-white hover:text-blue-600" title="Copy" onClick={() => copy(v)}>{v} ⧉</button>
                  </div>
                ))}
                {!payAccount.verified && <p className="text-xs text-amber-700 dark:text-amber-400 pt-1">Check the name and number with {payName} before paying. Paying marks this account as checked.</p>}
              </div>
            ) : (
              <p className="mt-3 text-sm text-amber-700 dark:text-amber-400">No bank account saved{auto ? ' — add one before paying automatically.' : '. You can still pay in cash.'}</p>
            )}

            <div className="mt-3 space-y-3">
              <div>
                <label className="text-xs text-gray-500 dark:text-gray-400">Amount</label>
                {pay.kind === 'request' ? (
                  <input className={input} inputMode="numeric" value={payAmount}
                    onChange={e => {
                      const v = Number(e.target.value.replace(/\D/g, '')) || 0;
                      setPayAmount(v ? String(Math.min(v, payLimit)) : '');
                    }} />
                ) : (
                  <div className="text-xl font-semibold text-gray-900 dark:text-white">{inr(pay.due.amount)}</div>
                )}
                {pay.kind === 'request' && <p className="text-xs text-gray-500 mt-0.5">Up to {inr(payLimit)}. You can pay less than asked.</p>}
              </div>

              {!auto && payValue > 0 && (
                <>
                  <div>
                    <label className="text-xs text-gray-500 dark:text-gray-400">Paid by</label>
                    <select className={input} value={payMode} onChange={e => setPayMode(e.target.value)}>
                      <option value="bank">Bank transfer (IMPS / NEFT)</option>
                      <option value="upi">UPI</option>
                      <option value="cash">Cash</option>
                    </select>
                  </div>
                  {payMode !== 'cash' && (
                    <div>
                      <label className="text-xs text-gray-500 dark:text-gray-400">UTR / reference no.</label>
                      <input className={input} value={utr} onChange={e => setUtr(e.target.value.trim().slice(0, 40))} placeholder="From your bank or UPI app" />
                    </div>
                  )}
                  {upiLink && payMode === 'upi' && (
                    <a href={upiLink} className="block text-center text-sm text-blue-600 dark:text-blue-400 underline">Open UPI app with {inr(payValue)} filled in (phone only)</a>
                  )}
                </>
              )}
            </div>

            <div className="mt-5 grid grid-cols-3 gap-2">
              <button className="py-2.5 rounded-lg border border-gray-300 dark:border-gray-600 text-sm" disabled={busy} onClick={() => setPay(null)}>Cancel</button>
              <button className="col-span-2 py-2.5 rounded-lg bg-gray-900 dark:bg-white text-white dark:text-gray-900 text-sm font-medium disabled:opacity-40"
                disabled={busy || (payValue > 0 && !payOk)} onClick={doPay}>
                {busy ? 'Working…' : payValue <= 0 ? 'Close month (nothing to pay)' : auto ? `Pay ${inr(payValue)} now` : 'Mark as paid'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default AdminSalaryPanel;
