import React, { useCallback, useEffect, useState } from 'react';
import { attendanceApi } from '../../utils/attendance';
import {
  BankAccount, SalaryRequest, SalarySettlement, SalarySummary, inr, monthLabel, dayLabel,
} from '../../utils/salary';
import { PulseLoadAnimation } from '../ui/loading';
import SalaryBreakdownDialog from './SalaryBreakdownDialog';

type Lang = 'en' | 'hi';
const LANG_KEY = 'attendanceLang'; // shared with the Mark Attendance page

const detailBtn = 'font-medium text-gray-900 dark:text-white text-left hover:text-blue-600 dark:hover:text-blue-400';
const detailHint = 'text-xs font-normal text-blue-600 dark:text-blue-400 ml-1 whitespace-nowrap';

const TEXT = {
  en: {
    details: 'Details',
    loading: 'Loading salary...',
    loadFail: "Couldn't load salary",
    retry: 'Try again',
    notSetUp: "Your salary isn't set up yet. Ask admin to add your monthly salary.",
    tillDate: (d: string) => `Till ${d}`,
    unpaidDue: (d: string) => `Unpaid · due ${d}`,
    working: (p: number, h: number) => `Working days (${p} present${h ? ` + ${h} half` : ''})`,
    offs: (n: number) => `Paid weekly offs (${n})`,
    offsHeld: (d: string) => `held till ${d}`,
    taken: 'Already taken',
    hold: (n: number) => `On hold (${n} days)`,
    pending: 'Waiting request',
    available: 'You can request',
    legend: ['Taken', 'On hold', 'Available'],
    oldestFirst: 'Paid from the oldest unpaid month first',
    rate: (r: number, m: number, d: number) => `${inr(r)}/day (${inr(m)} ÷ ${d})`,
    requestTitle: 'Request payment',
    amount: 'Amount',
    max: 'Max',
    capped: (n: string) => `Limited to the maximum ${n}`,
    payTo: 'Pay to',
    note: 'Note (optional)',
    send: 'Send request',
    sending: 'Sending...',
    nothingNow: 'Nothing to request right now. 5 days of salary always stays on hold.',
    restPaid: (d: string) => `The rest, including weekly offs, is paid on ${d}`,
    inProgress: 'Your request',
    cancel: 'Cancel request',
    noAccount: 'Add a bank account to request payment',
    addAccount: '+ Add account',
    addAnother: '+ Add another account',
    accNo: 'Account number',
    accNo2: 'Re-enter account number',
    holder: 'Account holder name',
    mobile: 'Mobile number',
    ifsc: 'IFSC code',
    upi: 'UPI ID (optional)',
    ifscBad: 'IFSC code not found',
    accMismatch: "Account numbers don't match",
    save: 'Save account',
    saving: 'Saving...',
    cancelBtn: 'Cancel',
    verifyNote: 'Admin checks a new account before the first payment',
    verified: 'Verified',
    notVerified: 'Not checked yet',
    remove: 'Remove',
    myRequests: 'My requests',
    noRequests: 'No requests yet',
    past: 'Past salary',
    noPast: 'No salary paid through the app yet',
    final: 'Final',
    advances: 'Advances',
    paidOn: (d: string) => `Paid ${d}`,
    payableOn: (d: string) => `Payable ${d}`,
    status: {
      pending: 'Waiting', processing: 'Sending', paid: 'Paid', failed: 'Failed', rejected: 'Rejected', cancelled: 'Cancelled',
    } as Record<string, string>,
    sent: 'Request sent',
    accountSaved: 'Account saved',
    cancelled: 'Request cancelled',
  },
  hi: {
    details: 'विवरण',
    loading: 'वेतन लोड हो रहा है...',
    loadFail: 'वेतन लोड नहीं हो पाया',
    retry: 'फिर कोशिश करें',
    notSetUp: 'आपका वेतन अभी सेट नहीं है। एडमिन से अपना मासिक वेतन जुड़वाएँ।',
    tillDate: (d: string) => `${d} तक`,
    unpaidDue: (d: string) => `बकाया · ${d} को देय`,
    working: (p: number, h: number) => `काम के दिन (${p} हाज़िर${h ? ` + ${h} आधा` : ''})`,
    offs: (n: number) => `छुट्टी का भुगतान (${n})`,
    offsHeld: (d: string) => `${d} तक रोका`,
    taken: 'पहले लिया',
    hold: (n: number) => `रोका गया (${n} दिन)`,
    pending: 'लंबित अनुरोध',
    available: 'आप माँग सकते हैं',
    legend: ['लिया', 'रोका', 'उपलब्ध'],
    oldestFirst: 'सबसे पुराने बकाया महीने से पहले दिया जाता है',
    rate: (r: number, m: number, d: number) => `${inr(r)}/दिन (${inr(m)} ÷ ${d})`,
    requestTitle: 'भुगतान माँगें',
    amount: 'राशि',
    max: 'अधिकतम',
    capped: (n: string) => `अधिकतम ${n} तक ही`,
    payTo: 'किस खाते में',
    note: 'टिप्पणी (वैकल्पिक)',
    send: 'अनुरोध भेजें',
    sending: 'भेज रहे हैं...',
    nothingNow: 'अभी माँगने के लिए कुछ नहीं है। 5 दिन का वेतन हमेशा रोका जाता है।',
    restPaid: (d: string) => `बाकी, छुट्टियों सहित, ${d} को मिलेगा`,
    inProgress: 'आपका अनुरोध',
    cancel: 'अनुरोध रद्द करें',
    noAccount: 'भुगतान माँगने के लिए बैंक खाता जोड़ें',
    addAccount: '+ खाता जोड़ें',
    addAnother: '+ दूसरा खाता जोड़ें',
    accNo: 'खाता संख्या',
    accNo2: 'खाता संख्या दोबारा लिखें',
    holder: 'खाताधारक का नाम',
    mobile: 'मोबाइल नंबर',
    ifsc: 'IFSC कोड',
    upi: 'UPI ID (वैकल्पिक)',
    ifscBad: 'IFSC कोड नहीं मिला',
    accMismatch: 'दोनों खाता संख्या एक जैसी नहीं हैं',
    save: 'खाता सेव करें',
    saving: 'सेव हो रहा है...',
    cancelBtn: 'रद्द करें',
    verifyNote: 'पहले भुगतान से पहले एडमिन नया खाता जाँचेगा',
    verified: 'जाँचा गया',
    notVerified: 'अभी जाँचा नहीं',
    remove: 'हटाएँ',
    myRequests: 'मेरे अनुरोध',
    noRequests: 'अभी कोई अनुरोध नहीं',
    past: 'पिछला वेतन',
    noPast: 'ऐप से अभी कोई वेतन नहीं दिया गया',
    final: 'कुल',
    advances: 'अग्रिम',
    paidOn: (d: string) => `${d} को दिया`,
    payableOn: (d: string) => `${d} को देय`,
    status: {
      pending: 'लंबित', processing: 'भेजा जा रहा है', paid: 'भुगतान हुआ', failed: 'असफल', rejected: 'अस्वीकृत', cancelled: 'रद्द',
    } as Record<string, string>,
    sent: 'अनुरोध भेज दिया',
    accountSaved: 'खाता सेव हो गया',
    cancelled: 'अनुरोध रद्द हुआ',
  },
};

const STATUS_CLS: Record<string, string> = {
  pending: 'bg-yellow-100 text-yellow-800 dark:bg-yellow-900/40 dark:text-yellow-300',
  processing: 'bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300',
  paid: 'bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300',
  failed: 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300',
  rejected: 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300',
  cancelled: 'bg-gray-100 text-gray-600 dark:bg-gray-700 dark:text-gray-300',
};

const card = 'rounded-xl border border-gray-200 dark:border-gray-700 p-4 bg-white dark:bg-gray-800';
const input = 'w-full rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 px-3 py-2.5 text-sm text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500';
const muted = 'text-xs text-gray-500 dark:text-gray-400';

interface MyData {
  today: string;
  summary: SalarySummary;
  requests: SalaryRequest[];
  settlements: SalarySettlement[];
  accounts: BankAccount[];
}

const emptyForm = { accountNumber: '', accountNumber2: '', holderName: '', mobile: '', ifsc: '', upiId: '' };

const StaffSalaryPanel: React.FC<{ onToast: (message: string, type: 'success' | 'error') => void }> = ({ onToast }) => {
  const [lang, setLang] = useState<Lang>(() => (localStorage.getItem(LANG_KEY) === 'hi' ? 'hi' : 'en'));
  const t = TEXT[lang];
  const locale = lang === 'hi' ? 'hi-IN' : 'en-IN';
  const changeLang = (l: Lang) => { setLang(l); localStorage.setItem(LANG_KEY, l); };

  const [data, setData] = useState<MyData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [amount, setAmount] = useState('');
  const [capped, setCapped] = useState(false);
  const [accountId, setAccountId] = useState('');
  const [note, setNote] = useState('');
  const [sending, setSending] = useState(false);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [ifscInfo, setIfscInfo] = useState<{ valid: boolean | null; bankName?: string; branch?: string } | null>(null);
  const [savingAcc, setSavingAcc] = useState(false);
  const [detailMonth, setDetailMonth] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError('');
    try {
      const d = await attendanceApi<MyData>('/api/salary/my');
      setData(d);
      setAccountId(prev => (d.accounts.some(a => a.id === prev) ? prev : d.accounts[0]?.id || ''));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  // Look up the bank once a full IFSC is typed
  useEffect(() => {
    const code = form.ifsc.trim().toUpperCase();
    if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(code)) { setIfscInfo(null); return; }
    let live = true;
    attendanceApi<{ valid: boolean | null; bankName?: string; branch?: string }>(`/api/salary/ifsc/${code}`)
      .then(r => { if (live) setIfscInfo(r); })
      .catch(() => { if (live) setIfscInfo(null); });
    return () => { live = false; };
  }, [form.ifsc]);

  if (loading) {
    return (
      <div className="text-center py-10">
        <PulseLoadAnimation size="md" />
        <p className="text-gray-600 dark:text-gray-400 mt-4">{t.loading}</p>
      </div>
    );
  }
  if (error || !data) {
    return (
      <div className="text-center py-10">
        <p className="text-red-600 dark:text-red-400">{t.loadFail}: {error}</p>
        <button onClick={() => { setLoading(true); load(); }} className="mt-3 px-4 py-2 rounded-lg border border-gray-300 dark:border-gray-600 text-sm">{t.retry}</button>
      </div>
    );
  }

  const { summary, requests, settlements, accounts } = data;
  const max = summary.available;
  const openRequest = requests.find(r => r.status === 'pending' || r.status === 'processing');
  const currentMonth = summary.months.find(m => !m.complete);
  const takenTotal = summary.months.reduce((s, m) => s + m.taken, 0);
  const earnedTotal = summary.months.reduce((s, m) => s + m.working + m.offAmount, 0);
  const latestDue = summary.months.length ? summary.months[summary.months.length - 1].dueDate : '';

  // Bar: taken | on hold (5 days + weekly offs + waiting request) | available
  const barTotal = Math.max(earnedTotal, 1);
  const pct = (n: number) => `${Math.max(0, Math.min(100, (n / barTotal) * 100))}%`;
  const heldTotal = Math.max(0, earnedTotal - takenTotal - max);

  const onAmount = (raw: string) => {
    const digits = raw.replace(/\D/g, '').replace(/^0+/, '');
    let v = digits ? Number(digits) : 0;
    const over = v > max;
    if (over) v = max;
    setCapped(over);
    setAmount(v ? String(v) : '');
  };

  const send = async () => {
    const v = Number(amount);
    if (!v || v > max || !accountId) return;
    setSending(true);
    try {
      await attendanceApi('/api/salary/requests', 'POST', { amount: v, accountId, note });
      onToast(t.sent, 'success');
      setAmount(''); setNote(''); setCapped(false);
      await load();
    } catch (e) {
      onToast(e instanceof Error ? e.message : String(e), 'error');
      await load();
    } finally {
      setSending(false);
    }
  };

  const cancelRequest = async (id: string) => {
    try {
      await attendanceApi(`/api/salary/requests/${id}/cancel`, 'POST', {});
      onToast(t.cancelled, 'success');
      await load();
    } catch (e) {
      onToast(e instanceof Error ? e.message : String(e), 'error');
    }
  };

  const saveAccount = async () => {
    if (form.accountNumber !== form.accountNumber2) { onToast(t.accMismatch, 'error'); return; }
    setSavingAcc(true);
    try {
      const r = await attendanceApi<{ account: BankAccount }>('/api/salary/accounts', 'POST', {
        accountNumber: form.accountNumber, holderName: form.holderName, mobile: form.mobile, ifsc: form.ifsc, upiId: form.upiId,
      });
      onToast(t.accountSaved, 'success');
      setForm(emptyForm); setAdding(false);
      await load();
      setAccountId(r.account.id);
    } catch (e) {
      onToast(e instanceof Error ? e.message : String(e), 'error');
    } finally {
      setSavingAcc(false);
    }
  };

  const removeAccount = async (id: string) => {
    try {
      await attendanceApi(`/api/salary/accounts/${id}`, 'DELETE');
      await load();
    } catch (e) {
      onToast(e instanceof Error ? e.message : String(e), 'error');
    }
  };

  const accMismatch = form.accountNumber2.length > 0 && form.accountNumber !== form.accountNumber2;
  const canSave = /^\d{9,18}$/.test(form.accountNumber) && !accMismatch && form.accountNumber2.length > 0
    && form.holderName.trim().length >= 2 && /^[6-9]\d{9}$/.test(form.mobile) && /^[A-Z]{4}0[A-Z0-9]{6}$/.test(form.ifsc.toUpperCase())
    && ifscInfo?.valid !== false;

  const accountBlock = (
    <div className="mt-3">
      <div className={muted}>{t.payTo}</div>
      {adding ? (
        <div className="mt-1.5 rounded-lg border border-blue-300 dark:border-blue-700 p-3 space-y-2">
          <input className={input} inputMode="numeric" placeholder={t.accNo} value={form.accountNumber}
            onChange={e => setForm({ ...form, accountNumber: e.target.value.replace(/\D/g, '').slice(0, 18) })} />
          <input className={input} inputMode="numeric" placeholder={t.accNo2} value={form.accountNumber2}
            onChange={e => setForm({ ...form, accountNumber2: e.target.value.replace(/\D/g, '').slice(0, 18) })} />
          {accMismatch && <p className="text-xs text-red-600 dark:text-red-400">{t.accMismatch}</p>}
          <input className={input} placeholder={t.holder} value={form.holderName}
            onChange={e => setForm({ ...form, holderName: e.target.value.slice(0, 60) })} />
          <input className={input} inputMode="tel" placeholder={t.mobile} value={form.mobile}
            onChange={e => setForm({ ...form, mobile: e.target.value.replace(/\D/g, '').slice(0, 10) })} />
          <input className={`${input} uppercase`} placeholder={t.ifsc} value={form.ifsc}
            onChange={e => setForm({ ...form, ifsc: e.target.value.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 11) })} />
          {ifscInfo?.valid === true && <p className="text-xs text-green-700 dark:text-green-400">✓ {ifscInfo.bankName}{ifscInfo.branch ? ` · ${ifscInfo.branch}` : ''}</p>}
          {ifscInfo?.valid === false && <p className="text-xs text-red-600 dark:text-red-400">{t.ifscBad}</p>}
          <input className={input} placeholder={t.upi} value={form.upiId}
            onChange={e => setForm({ ...form, upiId: e.target.value.trim().slice(0, 60) })} />
          <div className="grid grid-cols-3 gap-2 pt-1">
            <button onClick={() => { setAdding(false); setForm(emptyForm); }}
              className="py-2.5 rounded-lg border border-gray-300 dark:border-gray-600 text-sm text-gray-700 dark:text-gray-200">{t.cancelBtn}</button>
            <button onClick={saveAccount} disabled={!canSave || savingAcc}
              className="col-span-2 py-2.5 rounded-lg bg-gray-900 dark:bg-white text-white dark:text-gray-900 text-sm font-medium disabled:opacity-40">
              {savingAcc ? t.saving : t.save}
            </button>
          </div>
          <p className={muted}>{t.verifyNote}</p>
        </div>
      ) : accounts.length === 0 ? (
        <div className="mt-1.5 rounded-lg border border-dashed border-gray-300 dark:border-gray-600 p-3 text-center">
          <p className={muted}>{t.noAccount}</p>
          <button onClick={() => setAdding(true)} className="mt-2 px-4 py-2 rounded-lg border border-gray-300 dark:border-gray-600 text-sm font-medium text-gray-800 dark:text-gray-100">{t.addAccount}</button>
        </div>
      ) : (
        <>
          <select className={`${input} mt-1.5`} value={accountId}
            onChange={e => { if (e.target.value === '__add') setAdding(true); else setAccountId(e.target.value); }}>
            {accounts.map(a => (
              <option key={a.id} value={a.id}>
                {(a.bankName || a.ifsc.slice(0, 4))} {a.accountNumber} · {a.holderName}{a.verified ? ' ✓' : ''}
              </option>
            ))}
            {accounts.length < 3 && <option value="__add">{t.addAnother}</option>}
          </select>
          {(() => {
            const a = accounts.find(x => x.id === accountId);
            if (!a) return null;
            return (
              <div className="flex items-center justify-between mt-1">
                <span className={`text-xs ${a.verified ? 'text-green-700 dark:text-green-400' : 'text-amber-700 dark:text-amber-400'}`}>
                  {a.verified ? `✓ ${t.verified}` : t.notVerified}
                </span>
                <button onClick={() => removeAccount(a.id)} className="text-xs text-red-600 dark:text-red-400 hover:underline">{t.remove}</button>
              </div>
            );
          })()}
        </>
      )}
    </div>
  );

  return (
    <div className="max-w-md mx-auto space-y-3">
      <div className="flex justify-end">
        <div className="flex rounded-full border border-gray-300 dark:border-gray-600 overflow-hidden text-xs font-medium">
          {(['en', 'hi'] as Lang[]).map(l => (
            <button key={l} onClick={() => changeLang(l)}
              className={`px-3 py-1.5 ${lang === l ? 'bg-gray-900 text-white dark:bg-white dark:text-gray-900' : 'text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700'}`}>
              {l === 'en' ? 'EN' : 'हिं'}
            </button>
          ))}
        </div>
      </div>

      {!summary.configured ? (
        <div className={`${card} text-center text-sm text-gray-600 dark:text-gray-300`}>{t.notSetUp}</div>
      ) : (
        <>
          {/* Earnings */}
          <div className={card}>
            <div className="text-xs text-gray-500 dark:text-gray-400">{t.available}</div>
            <div className="text-3xl font-semibold text-green-600 dark:text-green-400">{inr(max)}</div>
            <div className={muted}>{t.rate(summary.dailyRate, summary.monthlySalary, currentMonth?.daysInMonth || 30)}</div>

            <div className="flex h-2.5 rounded-full overflow-hidden bg-gray-100 dark:bg-gray-700 mt-3">
              <div className="bg-blue-500" style={{ width: pct(takenTotal) }} />
              <div className="bg-amber-400" style={{ width: pct(heldTotal) }} />
              <div className="bg-green-500" style={{ width: pct(max) }} />
            </div>
            <div className="flex justify-between text-[11px] text-gray-500 dark:text-gray-400 mt-1">
              <span><span className="inline-block w-2 h-2 rounded-sm bg-blue-500 mr-1" />{t.legend[0]}</span>
              <span><span className="inline-block w-2 h-2 rounded-sm bg-amber-400 mr-1" />{t.legend[1]}</span>
              <span><span className="inline-block w-2 h-2 rounded-sm bg-green-500 mr-1" />{t.legend[2]}</span>
            </div>

            {summary.months.map(m => (
              <div key={m.month} className="mt-3 pt-3 border-t border-gray-100 dark:border-gray-700 text-sm">
                <div className="flex items-center justify-between">
                  <button className={detailBtn} onClick={() => setDetailMonth(m.month)}>{monthLabel(m.month, locale)} <span className={detailHint}>{t.details} ›</span></button>
                  <span className={`text-[11px] px-2 py-0.5 rounded-full ${m.complete
                    ? 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300'
                    : 'bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300'}`}>
                    {m.complete ? t.unpaidDue(dayLabel(m.dueDate, locale)) : t.tillDate(dayLabel(m.upTo, locale))}
                  </span>
                </div>
                <div className="flex justify-between mt-1.5"><span className="text-gray-500 dark:text-gray-400">{t.working(m.presentDays, m.halfDays)}</span><span className="text-gray-900 dark:text-white">{inr(m.working)}</span></div>
                {m.offAmount > 0 && (
                  <div className="flex justify-between"><span className="text-gray-500 dark:text-gray-400">{t.offs(m.weeklyOffPaidDays)}</span>
                    <span className="text-amber-700 dark:text-amber-400">{inr(m.offAmount)} <span className="text-[11px]">· {t.offsHeld(dayLabel(m.dueDate, locale))}</span></span></div>
                )}
                {m.taken > 0 && (
                  <div className="flex justify-between"><span className="text-gray-500 dark:text-gray-400">{t.taken}</span><span className="text-gray-900 dark:text-white">− {inr(m.taken)}</span></div>
                )}
              </div>
            ))}

            <div className="mt-3 pt-3 border-t border-gray-100 dark:border-gray-700 text-sm space-y-0.5">
              <div className="flex justify-between"><span className="text-gray-500 dark:text-gray-400">{t.hold(summary.holdDays)}</span><span className="text-gray-900 dark:text-white">− {inr(summary.hold)}</span></div>
              {summary.pending > 0 && (
                <div className="flex justify-between"><span className="text-gray-500 dark:text-gray-400">{t.pending}</span><span className="text-gray-900 dark:text-white">− {inr(summary.pending)}</span></div>
              )}
              <div className="flex justify-between pt-1"><span className="font-medium text-gray-900 dark:text-white">{t.available}</span><span className="font-semibold text-green-600 dark:text-green-400">{inr(max)}</span></div>
              {summary.months.length > 1 && <p className={muted}>{t.oldestFirst}</p>}
            </div>
          </div>

          {/* Request */}
          <div className={card}>
            {openRequest ? (
              <>
                <div className="flex items-center justify-between">
                  <span className="font-medium text-gray-900 dark:text-white">{t.inProgress}</span>
                  <span className={`text-[11px] px-2 py-0.5 rounded-full ${STATUS_CLS[openRequest.status]}`}>{t.status[openRequest.status]}</span>
                </div>
                <div className="text-2xl font-semibold mt-1 text-gray-900 dark:text-white">{inr(openRequest.amount)}</div>
                <div className={muted}>{dayLabel(openRequest.createdAt, locale)}{openRequest.accountLast4 ? ` · ••••${openRequest.accountLast4}` : ''}</div>
                {openRequest.status === 'pending' && (
                  <button onClick={() => cancelRequest(openRequest.id)}
                    className="mt-3 w-full py-2.5 rounded-lg border border-gray-300 dark:border-gray-600 text-sm text-gray-700 dark:text-gray-200">{t.cancel}</button>
                )}
              </>
            ) : (
              <>
                <div className="font-medium text-gray-900 dark:text-white">{t.requestTitle}</div>
                {max <= 0 ? (
                  <p className={`${muted} mt-2`}>{t.nothingNow}</p>
                ) : (
                  <>
                    <div className={`${muted} mt-3`}>{t.amount}</div>
                    <div className="flex gap-2 mt-1.5">
                      <div className="relative flex-1">
                        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500">₹</span>
                        <input className={`${input} pl-7`} inputMode="numeric" value={amount} placeholder="0"
                          onChange={e => onAmount(e.target.value)} />
                      </div>
                      <button onClick={() => { setAmount(String(max)); setCapped(false); }}
                        className="px-3 rounded-lg border border-gray-300 dark:border-gray-600 text-xs font-medium text-gray-700 dark:text-gray-200 whitespace-nowrap">
                        {t.max} {inr(max)}
                      </button>
                    </div>
                    {capped && <p className="text-xs text-amber-700 dark:text-amber-400 mt-1">{t.capped(inr(max))}</p>}
                    {accountBlock}
                    <input className={`${input} mt-3`} placeholder={t.note} value={note} onChange={e => setNote(e.target.value.slice(0, 200))} />
                    <button onClick={send} disabled={sending || !Number(amount) || !accountId || adding}
                      className="mt-3 w-full py-3 rounded-xl bg-gray-900 dark:bg-white text-white dark:text-gray-900 font-medium disabled:opacity-40">
                      {sending ? t.sending : t.send}
                    </button>
                  </>
                )}
                {latestDue && <p className={`${muted} mt-2`}>{t.restPaid(dayLabel(latestDue, locale))}</p>}
              </>
            )}
            {/* Let staff add / manage accounts even when nothing can be requested yet */}
            {!openRequest && max <= 0 && accountBlock}
          </div>
        </>
      )}

      {/* Requests history */}
      <div className={card}>
        <div className="font-medium text-gray-900 dark:text-white mb-1">{t.myRequests}</div>
        {requests.length === 0 ? <p className={muted}>{t.noRequests}</p> : requests.map(r => (
          <div key={r.id} className="flex items-center justify-between py-2 border-t border-gray-100 dark:border-gray-700 text-sm first:border-t-0">
            <div>
              <div className="text-gray-900 dark:text-white">{inr(r.paidAmount ?? r.amount)} · {dayLabel(r.createdAt, locale)}</div>
              {(r.utr || r.reason || r.failureReason) && (
                <div className={muted}>{r.utr ? `UTR ${r.utr}` : r.reason || r.failureReason}</div>
              )}
            </div>
            <span className={`text-[11px] px-2 py-0.5 rounded-full ${STATUS_CLS[r.status]}`}>{t.status[r.status]}</span>
          </div>
        ))}
      </div>

      {/* Past salary */}
      <div className={card}>
        <div className="font-medium text-gray-900 dark:text-white mb-1">{t.past}</div>
        {summary.months.filter(m => m.complete).map(m => (
          <div key={m.month} className="py-2 border-t border-gray-100 dark:border-gray-700 text-sm first:border-t-0">
            <div className="flex items-center justify-between">
              <button className={detailBtn} onClick={() => setDetailMonth(m.month)}>{monthLabel(m.month, locale)} <span className={detailHint}>{t.details} ›</span></button>
              <span className="text-[11px] px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300">{t.payableOn(dayLabel(m.dueDate, locale))}</span>
            </div>
            <div className="flex justify-between mt-1 text-xs text-gray-500 dark:text-gray-400">
              <span>{t.final} {inr(m.gross)}</span><span>{t.advances} −{inr(m.taken)}</span>
              <span className="text-gray-900 dark:text-white font-medium">{inr(Math.max(0, m.settlementDue))}</span>
            </div>
          </div>
        ))}
        {settlements.filter(s => s.status !== 'failed').map(s => (
          <div key={s.id} className="py-2 border-t border-gray-100 dark:border-gray-700 text-sm first:border-t-0">
            <div className="flex items-center justify-between">
              <button className={detailBtn} onClick={() => setDetailMonth(s.month)}>{monthLabel(s.month, locale)} <span className={detailHint}>{t.details} ›</span></button>
              <span className={`text-[11px] px-2 py-0.5 rounded-full ${STATUS_CLS[s.status]}`}>
                {s.status === 'paid' && s.paidAt ? t.paidOn(dayLabel(s.paidAt, locale)) : t.status[s.status]}
              </span>
            </div>
            <div className="flex justify-between mt-1 text-xs text-gray-500 dark:text-gray-400">
              <span>{t.final} {inr(s.gross)}</span><span>{t.advances} −{inr(s.advances)}</span>
              <span className="text-gray-900 dark:text-white font-medium">{inr(s.amount)}</span>
            </div>
            {s.utr && <div className={muted}>UTR {s.utr}</div>}
          </div>
        ))}
        {summary.months.every(m => !m.complete) && settlements.filter(s => s.status !== 'failed').length === 0 && (
          <p className={muted}>{t.noPast}</p>
        )}
      </div>

      {detailMonth && <SalaryBreakdownDialog month={detailMonth} lang={lang} onClose={() => setDetailMonth(null)} />}
    </div>
  );
};

export default StaffSalaryPanel;
