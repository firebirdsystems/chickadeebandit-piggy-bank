/**
 * Pure business logic for the Piggy Bank app.
 * No DOM, no fetch — importable in both browser and test environments.
 */

export function fmtMoney(cents) {
  const neg = cents < 0;
  return `${neg ? "-" : ""}$${(Math.abs(cents) / 100).toFixed(2)}`;
}

export function fmtTime(minutes) {
  const sign = minutes < 0 ? "-" : "";
  const m = Math.abs(minutes);
  if (m < 60) return `${sign}${m}m`;
  const h = Math.floor(m / 60), rem = m % 60;
  return sign + (rem > 0 ? `${h}h ${rem}m` : `${h}h`);
}

export function fmtBalance(bank) {
  return bank.type === "money" ? fmtMoney(bank.balance) : fmtTime(bank.balance);
}

export function fmtAmount(amount, type) {
  const s = type === "money" ? fmtMoney(Math.abs(amount)) : fmtTime(Math.abs(amount));
  return (amount >= 0 ? "+" : "−") + s;
}

export function fmtDate(iso) {
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

export function goalProgress(goal, bank) {
  const target = Math.max(0, Number(goal?.target ?? 0));
  if (target === 0) return 0;
  const balance = Math.max(0, Number(bank?.balance ?? 0));
  // Rounded down: 100% means reached, which 99.6% is not.
  return Math.min(100, Math.floor((balance / target) * 100));
}

export function remainingForGoal(goal, bank) {
  return Math.max(0, Number(goal?.target ?? 0) - Math.max(0, Number(bank?.balance ?? 0)));
}

// The hub's own test for an adult member (hub-sdk `isAdult`), repeated here so
// the role rules below can be unit-tested without the browser-only SDK.
function isAdultMember(member) {
  return !!member && (member.role === "adult" || member.role === "admin");
}

/**
 * Whether a member manages other members' banks. Mirrors the hub's rule for
 * the bank, goal and transaction tables (adult_writable with a member read
 * column): any adult in a household, and only the steward in a shared space.
 * An adult who merely takes part in a space reads and writes their own rows
 * alone, so a family overview offered to them would be empty and its buttons
 * refused.
 */
export function managesBanks(member, { tenantKind = "household", isAdmin = false } = {}) {
  return tenantKind === "household" ? isAdultMember(member) : isAdmin === true;
}

/**
 * True when the member list loaded and holds no child. Banks are opened for
 * children, so without one there is nobody to open a bank for. An empty list
 * means the members could not be read, which says nothing either way.
 */
export function hasNoChildren(members) {
  return members.length > 0 && !members.some(m => !isAdultMember(m));
}

/**
 * Runs tasks that share a key one after another, in the order they were asked
 * for; tasks under different keys do not wait for each other. A task that
 * fails rejects for its own caller and does not hold up the next.
 */
export function serialByKey() {
  const tails = new Map();
  return (key, task) => {
    const run = (tails.get(key) ?? Promise.resolve()).then(task);
    const tail = run.catch(() => {}).finally(() => { if (tails.get(key) === tail) tails.delete(key); });
    tails.set(key, tail);
    return run;
  };
}

/** The sum of the amounts drawn ahead of the hub's answer (a Map of id → row). */
export function pendingTotal(pending) {
  let total = 0;
  for (const tx of pending?.values() ?? []) total += Number(tx.amount ?? 0);
  return total;
}

/**
 * A bank's recent rows as read from the ledger, with the rows still waiting on
 * the hub's answer kept at the top, newest first, and cut to `limit`. A waiting
 * row the ledger already returned is not shown twice.
 */
export function withPending(rows, pending, limit) {
  const known = new Set(rows.map(row => row.id));
  const waiting = [...(pending?.values() ?? [])].filter(tx => !known.has(tx.id)).reverse();
  return [...waiting, ...rows].slice(0, limit);
}

// ── Page logic ───────────────────────────────────────────────────────────────
// What index.html adds up, reads from its forms and writes, with the page's
// state passed in.

/**
 * One bank's balance: the retention rollup, plus the sum of the live
 * transactions, plus what the page has drawn and not yet heard back about (the
 * ledger cannot hold those yet). Either sum is missing for a bank with none.
 */
export function ledgerBalance(rollup, tail, pending) {
  return Number(rollup ?? 0) + Number(tail ?? 0) + pendingTotal(pending);
}

/** Sets each bank's balance from the per-bank sums the hub answered. */
export function setBalances(banks, tailRows, rollupRows, unsettled) {
  const tails = new Map((tailRows ?? []).map(row => [row.bank_id, row.tail]));
  const rollups = new Map((rollupRows ?? []).map(row => [row.bank_id, row.amount]));
  for (const bank of banks) bank.balance = ledgerBalance(rollups.get(bank.id), tails.get(bank.id), unsettled[bank.id]);
}

/**
 * What an amount box holds, in the bank's own unit: whole cents for dollars
 * typed into a money bank, whole minutes for screen time. Null when it holds
 * no amount above zero, or one too small to come to a whole cent or minute.
 */
export function enteredAmount(value, type) {
  const raw = parseFloat(value);
  const amount = type === "money" ? Math.round(raw * 100) : Math.round(raw);
  return amount > 0 ? amount : null;
}

/** The signed amount of a transaction: taking away is stored as a negative. */
export function signedAmount(amount, isDeposit) {
  return amount * (isDeposit ? 1 : -1);
}

export function insertBank({ id, memberId, type, now }) {
  const name = type === "money" ? "Money" : "Screen Time";
  return {
    sql: `INSERT INTO app_piggy_bank__piggy_banks (id, member_id, name, type, balance, created_at) VALUES (?, ?, ?, ?, 0, ?)`,
    params: [id, memberId, name, type, now],
  };
}

export function insertTransaction(tx) {
  return {
    sql: `INSERT INTO app_piggy_bank__transactions (id, bank_id, member_id, actor_id, amount, note, source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    params: [tx.id, tx.bank_id, tx.member_id, tx.actor_id, tx.amount, tx.note, tx.source, tx.created_at],
  };
}

export function insertGoal({ id, memberId, bankType, title, target, now }) {
  return {
    sql: `INSERT INTO app_piggy_bank__savings_goals (id, member_id, bank_type, title, target, status, created_at)
     VALUES (?, ?, ?, ?, ?, 'active', ?)`,
    params: [id, memberId, bankType, title, target, now],
  };
}

/** The goals saved for in this bank: its member's, of its own kind. */
export function goalsForBank(goals, bank) {
  return goals.filter(g => g.member_id === bank.member_id && g.bank_type === bank.type);
}

/** How far a goal still is, or that it is reached. */
export function goalRemainingText(goal, bank) {
  const remaining = remainingForGoal(goal, bank);
  return remaining === 0 ? "Ready!" : `${fmtAmount(remaining, bank.type).replace("+", "")} to go`;
}

/** Who the family overview shows: every child, then any adult who has a bank. */
export function overviewMembers(members, banks) {
  const kids = members.filter(m => !isAdultMember(m));
  const adults = members.filter(m => isAdultMember(m) && banks.some(b => b.member_id === m.id));
  return [...kids, ...adults];
}

/** Who a transaction is shown as coming from. */
export function txActorName(tx, members) {
  const actor = members.find(m => m.id === tx.actor_id);
  return tx.source === "chores" ? "Chores" : tx.source === "automation" ? "Automation" : (actor?.name ?? "Admin");
}

/** The automations the hub should be running by itself that someone switched off. */
export function switchedOffTitles(list) {
  return (list ?? []).filter((a) => a.automatic && a.state === "off").map((a) => a.title);
}
