// Pure calculations shared by the admin panel and the website. No database access here.
export const sum = (rows, pick = row => row) => rows.reduce((total, row) => total + pick(row), 0);
const id = value => String(value);

const dhaka = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Dhaka', year: 'numeric', month: '2-digit', day: '2-digit' });
export function today(now = new Date()) {
  const parts = Object.fromEntries(dhaka.formatToParts(now).map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export const currentMonth = now => today(now).slice(0, 7);

export function monthsBetween(from, to) {
  if (!from || !to || from > to) return [];
  const months = [];
  let [year, month] = from.split('-').map(Number);
  for (let key = from; key <= to; key = `${year}-${String(month).padStart(2, '0')}`) {
    months.push(key);
    if (++month > 12) { year++; month = 1; }
  }
  return months;
}

const followingMonth = key => {
  const [year, month] = key.split('-').map(Number);
  return month === 12 ? `${year + 1}-01` : `${year}-${String(month + 1).padStart(2, '0')}`;
};

/**
 * What a member owes. Everyone owes every collection month from the first one, whenever they joined.
 * The money they have paid (verified deposits) covers those months from the oldest on, one monthly amount
 * each; the months left over are due. Whatever is paid beyond the last collection month is paid in advance,
 * and the advance months are the ones right after it. Pending applicants owe nothing; inactive members
 * stop at the month they became inactive.
 */
export function memberDues(member, payments, settings) {
  const start = settings.collectionStart;
  let end = settings.lastCollectionMonth;
  if (member.status === 'inactive' && member.inactiveMonth && member.inactiveMonth < end) end = member.inactiveMonth;
  const expected = member.status === 'pending' ? [] : monthsBetween(start, end);
  const verified = payments.filter(row => id(row.memberId) === id(member._id) && row.status === 'verified');
  const paidAmount = sum(verified, row => row.amount);
  const covered = member.monthly > 0 ? Math.floor(paidAmount / member.monthly) : 0;
  const paidInside = Math.min(covered, expected.length);
  const advanceMonths = [];
  for (let key = followingMonth(end); advanceMonths.length < covered - expected.length; key = followingMonth(key)) advanceMonths.push(key);
  const dueMonths = expected.slice(paidInside);
  return {
    expectedMonths: expected,
    expectedCount: expected.length,
    paidMonths: [...expected.slice(0, paidInside), ...advanceMonths],
    paidCount: paidInside,
    dueMonths,
    advanceMonths,
    paidAmount,
    dueAmount: Math.max(0, expected.length * member.monthly - paidAmount),
  };
}

/**
 * One investment account: what is expected, received and still pending month by month.
 * `collected` is the profit as typed on the profit record. A month's `cost` is the total of that
 * month's cost records, and `net` is always collected minus cost. Every balance uses `net`. For pending profit a month's cost counts as paid, as in the sheet.
 */
export function accountSummary(account, entries, records, through, allCosts = []) {
  const own = entries.filter(row => id(row.accountId) === id(account._id));
  const profits = records.filter(row => id(row.accountId) === id(account._id));
  const costs = allCosts.filter(row => id(row.accountId) === id(account._id));
  const starts = [...own.map(row => row.firstProfitMonth), ...profits.map(row => row.month), ...costs.map(row => row.month)].sort();
  const months = starts.length ? monthsBetween(starts[0], `${through.slice(0, 4)}-12`).map(month => {
    const record = profits.find(row => row.month === month);
    const expected = sum(own.filter(row => row.status === 'running' && row.firstProfitMonth <= month), row => row.monthlyProfit);
    const collected = record?.collected ?? 0;
    const monthCosts = costs.filter(row => row.month === month);
    const cost = sum(monthCosts, row => row.amount);
    const due = month <= through;
    // Pending profit: what was expected, less what came in and what the cost took (the sheet counts a cashout cost as paid).
    const received = collected + cost;
    const status = (expected > 0 && received >= expected) || (expected === 0 && received > 0) ? 'collected'
      : received > 0 ? 'partial' : expected > 0 ? (due ? 'pending' : 'upcoming') : 'none';
    return { month, expected, collected, cost, net: collected - cost, received, due, pending: due ? Math.max(0, expected - received) : 0, status,
      note: record?.note ?? '', costNote: monthCosts.map(row => row.note).filter(Boolean).join('; '), recordId: record ? id(record._id) : null };
  }) : [];
  const passed = months.filter(row => row.due && row.expected > 0);
  return {
    id: id(account._id),
    name: account.name,
    entries: own,
    months,
    invested: sum(own.filter(row => row.status !== 'planned'), row => row.amount),
    monthlyProfit: sum(own.filter(row => row.status === 'running'), row => row.monthlyProfit),
    monthsPassed: passed.length,
    monthsCollected: passed.filter(row => row.status === 'collected').length,
    collected: sum(profits, row => row.collected),
    cost: sum(costs, row => row.amount),
    net: sum(profits, row => row.collected) - sum(costs, row => row.amount),
    expected: sum(months.filter(row => row.due), row => row.expected),
    pending: sum(months, row => row.pending),
  };
}

/**
 * Website profit sheet: the closed months of one account, from its first profit month.
 * A month after the closing month is shown too once the admin has recorded a profit or a cost for it,
 * so a new cost never goes missing from the website. Such a month is `open`: it adds its cost and any
 * recorded profit to the totals, but its expected profit is not counted as due yet.
 */
export function profitLedger(account, through) {
  const closed = account.months.filter(row => row.month <= through);
  const open = account.months.filter(row => row.month > through && (row.recordId || row.cost > 0));
  const shown = [...closed, ...open];
  const expected = sum(closed, row => row.expected);
  const gross = sum(shown, row => row.collected);
  const received = sum(closed, row => row.received);
  return {
    months: shown.map(row => ({ month: row.month, expected: row.expected, received: row.net, cost: row.cost, costNote: row.costNote,
      status: row.month > through ? (row.recordId ? 'collected' : 'open') : (row.recordId ? 'collected' : 'due') })),
    monthsRun: closed.length,
    monthsCollected: closed.filter(row => row.recordId).length,
    expected,
    gross,
    net: sum(shown, row => row.net),
    cost: sum(shown, row => row.cost),
    pending: expected - received,
  };
}

/** Balances of the whole fund. Pending and rejected items are never counted. */
export function fundTotals({ payments, accounts, submissions, withdrawals }) {
  const verified = submissions.filter(row => row.status === 'verified');
  // Profit submissions booked onto an account record are already inside that record.
  const submissionProfit = sum(verified.filter(row => row.category === 'profit' && !row.appliedAccountId), row => row.amount);
  // Profit that counts is the net: what was earned minus the costs.
  const accountProfit = sum(accounts, row => row.net);
  const uninvestedProfit = sum(accounts.filter(row => row.invested === 0), row => row.net);
  const collected = sum(payments.filter(row => row.status === 'verified'), row => row.amount);
  const invested = sum(accounts, row => row.invested);
  const paidOut = sum(withdrawals.filter(row => row.status === 'paid'), row => row.amount);
  const profit = accountProfit + submissionProfit;
  const pendingRows = submissions.filter(row => row.status === 'pending');
  return {
    collected,
    invested,
    profit,
    earned: sum(accounts, row => row.collected) + submissionProfit,
    projectProfit: accountProfit - uninvestedProfit,
    personalProfit: uninvestedProfit + submissionProfit,
    cost: sum(accounts, row => row.cost),
    pendingProfit: sum(accounts, row => row.pending),
    paidOut,
    allTotal: collected + profit - paidOut,
    cash: collected + profit - invested - paidOut,
    pendingSubmissions: { count: pendingRows.length, amount: sum(pendingRows, row => row.amount) },
  };
}

/** A member's share of the profit is proportional to what they contributed. */
export function memberShare(paidAmount, totals, withdrawn = 0) {
  const ratio = totals.collected ? paidAmount / totals.collected : 0;
  const profitShare = Math.round(totals.profit * ratio);
  return { ratio, profitShare, currentValue: paidAmount + profitShare - withdrawn };
}

export const maskPhone = phone => phone ? `${phone.slice(0, 4)}•••${phone.slice(-4)}` : '';
export const initials = name => name.split(/\s+/).filter(word => word && !/^(md|m)$/i.test(word)).slice(0, 2)
  .map(word => word[0]).join('').toUpperCase();
