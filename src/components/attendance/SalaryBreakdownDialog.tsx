import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { attendanceApi } from '../../utils/attendance';
import { SalaryMonth, inr, monthLabel, dayLabel, PAY_MODE_LABEL } from '../../utils/salary';
import { PulseLoadAnimation } from '../ui/loading';

type Lang = 'en' | 'hi';

interface MonthDetail {
  userId: number;
  userName: string;
  month: SalaryMonth;
  settlement: { status: string; amount: number; gross: number; advances: number; paidAt: string | null; mode: string; utr: string } | null;
}

const TEXT = {
  en: {
    salary: 'salary',
    fromCalc: 'from Calculate Salary',
    fromAtt: 'from attendance',
    soFar: (d: string) => `so far, till ${d}`,
    loadFail: "Couldn't load the details",
    weekdays: ['M', 'T', 'W', 'T', 'F', 'S', 'S'],
    legend: { P: 'Present', H: 'Half day', A: 'Absent', '-': 'Not marked', W: 'Paid weekly off', O: 'Unpaid weekly off' } as Record<string, string>,
    present: 'Present', half: 'Half day', absent: 'Absent', offs: 'Weekly off',
    monthly: 'Monthly salary',
    perDay: 'Per day',
    perDaySub: (n: number) => `monthly salary ÷ ${n} days`,
    presentDays: 'Present days',
    halfDays: 'Half days',
    paidOffs: 'Paid weekly offs',
    paidOffsSub: (p: number, t: number) => `${p} of ${t} (only weeks with full attendance)`,
    paidUnpaid: (p: number, u: number) => `${p} paid, ${u} unpaid`,
    earned: 'Earned',
    addition: 'Addition',
    deduction: 'Deduction',
    final: 'Final salary',
    earnedSoFar: 'Earned so far',
    advances: 'Advances already paid',
    toPay: 'To pay',
    due: (d: string) => `due ${d}`,
    paid: 'Paid',
    paidOn: (d: string) => `on ${d}`,
    noteCalc: (d: string) => `Worked out in Calculate Salary${d ? ` on ${d}` : ''}.`,
    noteAtt: 'Worked out from attendance. Bonuses or deductions are added when admin runs Calculate Salary.',
    noteCurrent: 'This month is still running, so these figures grow as you mark attendance.',
    close: 'Close',
  },
  hi: {
    salary: 'वेतन',
    fromCalc: 'वेतन गणना से',
    fromAtt: 'हाज़िरी से',
    soFar: (d: string) => `अब तक, ${d} तक`,
    loadFail: 'विवरण लोड नहीं हो सका',
    weekdays: ['सो', 'मं', 'बु', 'गु', 'शु', 'श', 'र'],
    legend: { P: 'हाज़िर', H: 'आधा दिन', A: 'ग़ैरहाज़िर', '-': 'दर्ज नहीं', W: 'साप्ताहिक छुट्टी (भुगतान)', O: 'साप्ताहिक छुट्टी (बिना भुगतान)' } as Record<string, string>,
    present: 'हाज़िर', half: 'आधा दिन', absent: 'ग़ैरहाज़िर', offs: 'साप्ताहिक छुट्टी',
    monthly: 'मासिक वेतन',
    perDay: 'प्रति दिन',
    perDaySub: (n: number) => `मासिक वेतन ÷ ${n} दिन`,
    presentDays: 'हाज़िर दिन',
    halfDays: 'आधे दिन',
    paidOffs: 'भुगतान वाली साप्ताहिक छुट्टी',
    paidOffsSub: (p: number, t: number) => `${t} में से ${p} (केवल पूरी हाज़िरी वाले हफ़्ते)`,
    paidUnpaid: (p: number, u: number) => `${p} भुगतान, ${u} बिना भुगतान`,
    earned: 'कमाया',
    addition: 'जोड़',
    deduction: 'कटौती',
    final: 'अंतिम वेतन',
    earnedSoFar: 'अब तक कमाया',
    advances: 'पहले लिया गया अग्रिम',
    toPay: 'देय राशि',
    due: (d: string) => `${d} को देय`,
    paid: 'भुगतान हुआ',
    paidOn: (d: string) => `${d} को`,
    noteCalc: (d: string) => `वेतन गणना में तय किया गया${d ? ` (${d})` : ''}।`,
    noteAtt: 'हाज़िरी से निकाला गया। बोनस या कटौती तब जुड़ेगी जब एडमिन वेतन गणना करेगा।',
    noteCurrent: 'यह महीना अभी चल रहा है, हाज़िरी लगाने पर राशि बढ़ती जाएगी।',
    close: 'बंद करें',
  },
};

const DAY_CLS: Record<string, string> = {
  P: 'bg-green-500 text-white',
  H: 'bg-yellow-400 text-yellow-950',
  A: 'bg-red-500 text-white',
  '-': 'bg-red-50 text-red-700 ring-1 ring-inset ring-red-200 dark:bg-red-900/20 dark:text-red-300 dark:ring-red-800',
  W: 'bg-blue-500 text-white',
  O: 'bg-gray-200 text-gray-600 dark:bg-gray-600 dark:text-gray-200',
  '.': 'text-gray-300 dark:text-gray-600',
};

/** Month calendar from the one-letter-per-day string. */
const MonthCalendar: React.FC<{ ym: string; days: string; t: typeof TEXT['en'] }> = ({ ym, days, t }) => {
  const [y, m] = ym.split('-').map(Number);
  const lead = (new Date(y, m - 1, 1).getDay() + 6) % 7; // Monday first
  const used = new Set(days.split('').filter(c => c !== '.'));
  return (
    <div className="mt-4">
      <div className="grid grid-cols-7 gap-1 text-center text-[11px] text-gray-500 dark:text-gray-400 mb-1">
        {t.weekdays.map((w, i) => <div key={i}>{w}</div>)}
      </div>
      <div className="grid grid-cols-7 gap-1">
        {Array.from({ length: lead }).map((_, i) => <div key={`e${i}`} />)}
        {days.split('').map((c, i) => (
          <div key={i} title={t.legend[c] || ''}
            className={`h-9 rounded-md flex items-center justify-center text-xs font-medium ${DAY_CLS[c] || ''}`}>
            {i + 1}
          </div>
        ))}
      </div>
      <div className="flex flex-wrap gap-x-3 gap-y-1 mt-2 text-[11px] text-gray-600 dark:text-gray-300">
        {['P', 'H', 'A', '-', 'W', 'O'].filter(c => used.has(c)).map(c => (
          <span key={c} className="flex items-center gap-1"><span className={`inline-block w-3 h-3 rounded-sm ${DAY_CLS[c]}`} />{t.legend[c]}</span>
        ))}
      </div>
    </div>
  );
};

/**
 * Popup with a month's attendance calendar and how its salary is worked out.
 * Staff pass no userId (their own salary); admin passes the staff member's id.
 */
const SalaryBreakdownDialog: React.FC<{
  month: string;
  userId?: number;
  lang?: Lang;
  onClose: () => void;
}> = ({ month, userId, lang = 'en', onClose }) => {
  const t = TEXT[lang];
  const locale = lang === 'hi' ? 'hi-IN' : 'en-IN';
  const [detail, setDetail] = useState<MonthDetail | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    const url = userId ? `/api/salary/admin/month/${userId}/${month}` : `/api/salary/my/month/${month}`;
    attendanceApi<MonthDetail>(url)
      .then(r => { if (alive) setDetail(r); })
      .catch(e => { if (alive) setError(e?.message || t.loadFail); });
    return () => { alive = false; };
  }, [month, userId, t.loadFail]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const money = (n: number) => {
    const v = Math.round((n || 0) * 100) / 100;
    const f = Number.isInteger(v) ? 0 : 2;
    return `₹${v.toLocaleString('en-IN', { minimumFractionDigits: f, maximumFractionDigits: f })}`;
  };
  const Row = ({ label, sub, value, strong, tone }: { label: string; sub?: string; value: string; strong?: boolean; tone?: 'plus' | 'minus' | 'good' }) => (
    <div className={`flex items-start justify-between gap-3 py-1.5 ${strong ? 'font-semibold text-gray-900 dark:text-white' : 'text-gray-700 dark:text-gray-200'}`}>
      <div>{label}{sub && <div className="text-xs font-normal text-gray-500 dark:text-gray-400">{sub}</div>}</div>
      <div className={`whitespace-nowrap ${tone === 'plus' || tone === 'good' ? 'text-green-700 dark:text-green-400' : tone === 'minus' ? 'text-red-600 dark:text-red-400' : ''}`}>{value}</div>
    </div>
  );
  const Hr = () => <div className="border-t border-dashed border-gray-200 dark:border-gray-700 my-1" />;
  const Chip = ({ n, label, cls }: { n: number; label: string; cls: string }) => (
    <div className={`rounded-lg px-1 py-2 text-center ${cls}`}><div className="text-lg font-semibold">{n}</div><div className="text-[11px] leading-tight">{label}</div></div>
  );

  const m = detail?.month;
  const c = m?.calculation;
  const s = detail?.settlement;
  const isPaid = s?.status === 'paid';

  // Portal to <body> so the app sidebar (z 100001) can't sit on top of it
  return createPortal(
    <div className="fixed inset-0 z-[100005] bg-black/50 flex items-end sm:items-center justify-center sm:p-4" onClick={onClose}>
      <div className="w-full sm:max-w-md rounded-t-2xl sm:rounded-xl bg-white dark:bg-gray-800 p-5 shadow-xl max-h-[92vh] overflow-auto text-sm" onClick={e => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-2">
          <div>
            <h4 className="text-base font-semibold text-gray-900 dark:text-white">
              {userId && detail ? `${detail.userName} · ` : ''}{monthLabel(month, locale)} {t.salary}
            </h4>
            {m && (
              <div className="text-xs text-gray-500 dark:text-gray-400">
                {m.complete ? (c ? t.fromCalc : t.fromAtt) : t.soFar(dayLabel(m.upTo, locale))}
              </div>
            )}
          </div>
          <button className="text-gray-400 hover:text-gray-600 text-2xl leading-none -mt-1" onClick={onClose} aria-label={t.close}>×</button>
        </div>

        {!m && !error && <div className="py-10 text-center"><PulseLoadAnimation size="md" /></div>}
        {error && <p className="mt-4 text-red-600 dark:text-red-400">{error}</p>}

        {m && (
          <>
            <MonthCalendar ym={m.month} days={m.days || ''} t={t} />

            <div className="grid grid-cols-4 gap-2 mt-4">
              <Chip n={c ? c.presentDays : m.presentDays} label={t.present} cls="bg-green-50 text-green-800 dark:bg-green-900/30 dark:text-green-300" />
              <Chip n={c ? c.halfDays : m.halfDays} label={t.half} cls="bg-yellow-50 text-yellow-800 dark:bg-yellow-900/30 dark:text-yellow-300" />
              <Chip n={c ? c.absentDays : (m.absentDays ?? 0) + (m.unmarkedDays ?? 0)} label={t.absent} cls="bg-red-50 text-red-700 dark:bg-red-900/30 dark:text-red-300" />
              <Chip n={c ? c.weeklyOffPaidDays + c.weeklyOffUnpaidDays : (m.weeklyOffDays ?? 0)} label={t.offs} cls="bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-200" />
            </div>

            <div className="mt-4 rounded-lg border border-gray-200 dark:border-gray-700 px-3 py-2">
              <Row label={t.monthly} value={money(c ? c.monthlySalary : (m.monthlySalary ?? m.daily * m.daysInMonth))} />
              <Row label={t.perDay} sub={t.perDaySub(m.daysInMonth)} value={money(c ? c.dailySalary : m.daily)} />
              <Hr />
              {c ? (
                <>
                  <Row label={t.presentDays} sub={`${c.presentDays} × ${money(c.dailySalary)}`} value={money(c.presentDaysSalary)} />
                  {c.halfDays > 0 && <Row label={t.halfDays} sub={`${c.halfDays} × ½`} value={money(c.halfDaysSalary)} />}
                  <Row label={t.paidOffs} sub={t.paidUnpaid(c.weeklyOffPaidDays, c.weeklyOffUnpaidDays)} value={money(c.weeklyOffPaidAmount)} />
                  <Hr />
                  <Row label={t.earned} value={money(c.totalEarnedSalary)} strong />
                  {c.additions.map((a, i) => <Row key={`a${i}`} label={a.description || t.addition} value={`+ ${money(a.amount)}`} tone="plus" />)}
                  {c.deductions.map((a, i) => <Row key={`d${i}`} label={a.description || t.deduction} value={`− ${money(a.amount)}`} tone="minus" />)}
                </>
              ) : (
                <>
                  <Row label={t.presentDays} sub={`${m.presentDays} × ${money(m.daily)}`} value={money(m.presentDays * m.daily)} />
                  {m.halfDays > 0 && <Row label={t.halfDays} sub={`${m.halfDays} × ½ × ${money(m.daily)}`} value={money(m.halfDays * 0.5 * m.daily)} />}
                  <Row label={t.paidOffs} sub={t.paidOffsSub(m.weeklyOffPaidDays, m.weeklyOffDays ?? 0)} value={money(m.offAmount)} />
                </>
              )}
              <Hr />
              <Row label={m.complete ? t.final : t.earnedSoFar} value={money(m.gross)} strong />
              {m.taken > 0 && <Row label={t.advances} value={`− ${money(m.taken)}`} tone="minus" />}
              {m.complete && (
                <>
                  <Hr />
                  {isPaid
                    ? <Row label={t.paid} sub={[s?.paidAt ? t.paidOn(dayLabel(s.paidAt, locale)) : '', PAY_MODE_LABEL[s?.mode || ''] || '', s?.utr ? `UTR ${s.utr}` : ''].filter(Boolean).join(' · ')} value={inr(s?.amount || 0)} strong tone="good" />
                    : <Row label={t.toPay} sub={t.due(dayLabel(m.dueDate, locale))} value={inr(Math.max(0, m.settlementDue))} strong />}
                </>
              )}
            </div>

            <p className="mt-3 text-xs text-gray-500 dark:text-gray-400">
              {!m.complete ? t.noteCurrent : c ? t.noteCalc(c.calculatedAt ? dayLabel(c.calculatedAt, locale) : '') : t.noteAtt}
            </p>
          </>
        )}
        <button className="w-full mt-4 py-2 rounded-lg text-sm font-medium border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700" onClick={onClose}>{t.close}</button>
      </div>
    </div>,
    document.body,
  );
};

export default SalaryBreakdownDialog;
