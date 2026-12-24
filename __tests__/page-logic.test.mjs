import { beforeEach, describe, it, expect } from "vitest";
import {
  ledgerBalance, setBalances, enteredAmount, signedAmount, insertBank, insertTransaction, insertGoal,
  goalsForBank, goalRemainingText, goalProgress, fmtBalance, overviewMembers, txActorName, switchedOffTitles,
} from "../src/logic.js";

describe("a bank's balance", () => {
  const waiting = (...amounts) => new Map(amounts.map((amount, i) => [`t${i}`, { id: `t${i}`, amount }]));

  it("adds the retired history, the live transactions and what is still being saved", () => {
    expect(ledgerBalance(1000, 250, waiting(500, -100))).toBe(1650);
  });

  it("is what remains when any of the three is missing", () => {
    expect(ledgerBalance(undefined, 250, undefined)).toBe(250);
    expect(ledgerBalance(1000, undefined, undefined)).toBe(1000);
    expect(ledgerBalance(null, null, waiting(500))).toBe(500);
    expect(ledgerBalance(undefined, undefined, undefined)).toBe(0);
  });

  it("gives every bank its own sums and nobody else's", () => {
    const banks = [{ id: "ana-money", balance: 99 }, { id: "ana-time", balance: 99 }, { id: "ben-money", balance: 99 }];
    setBalances(
      banks,
      [{ bank_id: "ana-money", tail: 250 }, { bank_id: "ana-time", tail: -30 }],
      [{ bank_id: "ana-money", amount: 1000 }],
      { "ana-time": waiting(45) },
    );
    expect(banks.map(b => b.balance)).toEqual([1250, 15, 0]); // the stored column (99) is never used
  });

  it("is zero for every bank when the ledger is empty", () => {
    const banks = [{ id: "ana-money" }];
    setBalances(banks, undefined, undefined, {});
    expect(banks).toEqual([{ id: "ana-money", balance: 0 }]);
  });
});

describe("an amount typed into a form", () => {
  it("is stored as whole cents in a money bank, free of floating-point drift", () => {
    expect(enteredAmount("5", "money")).toBe(500);
    expect(enteredAmount("19.99", "money")).toBe(1999); // 19.99 * 100 is 1998.9999…
    expect(enteredAmount("0.01", "money")).toBe(1);
  });

  it("is stored as whole minutes in a screen time bank", () => {
    expect(enteredAmount("90", "screen_time")).toBe(90);
    expect(enteredAmount("29.6", "screen_time")).toBe(30);
  });

  it("is refused when it is empty, zero, negative or not a number", () => {
    for (const value of ["", "0", "-5", "abc"]) {
      expect(enteredAmount(value, "money")).toBe(null);
      expect(enteredAmount(value, "screen_time")).toBe(null);
    }
  });

  it("is refused when it rounds to nothing", () => {
    expect([enteredAmount("0.004", "money"), enteredAmount("0.4", "screen_time")]).toEqual([null, null]);
    expect([enteredAmount("0.005", "money"), enteredAmount("0.5", "screen_time")]).toEqual([1, 1]);
  });

  it("goes in when added and comes out when subtracted", () => {
    expect(signedAmount(500, true)).toBe(500);
    expect(signedAmount(500, false)).toBe(-500);
  });
});

describe("what is written", () => {
  const now = "2026-03-01T10:00:00Z";

  it("opens a bank for the member, named for its kind and holding nothing", () => {
    expect(insertBank({ id: "b1", memberId: "ana", type: "money", now })).toEqual({
      sql: "INSERT INTO app_piggy_bank__piggy_banks (id, member_id, name, type, balance, created_at) VALUES (?, ?, ?, ?, 0, ?)",
      params: ["b1", "ana", "Money", "money", now],
    });
    expect(insertBank({ id: "b2", memberId: "ana", type: "screen_time", now }).params).toEqual(["b2", "ana", "Screen Time", "screen_time", now]);
  });

  it("records a transaction against the bank's owner, with who made it", () => {
    expect(insertTransaction({ id: "t1", bank_id: "b1", member_id: "ana", actor_id: "mum", amount: -500, note: "Snack", source: "manual", created_at: now })).toEqual({
      sql: "INSERT INTO app_piggy_bank__transactions (id, bank_id, member_id, actor_id, amount, note, source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      params: ["t1", "b1", "ana", "mum", -500, "Snack", "manual", now],
    });
  });

  it("starts a goal active", () => {
    const { sql, params } = insertGoal({ id: "g1", memberId: "ana", bankType: "money", title: "Bike", target: 12000, now });
    expect(sql.replace(/\s+/g, " ")).toBe("INSERT INTO app_piggy_bank__savings_goals (id, member_id, bank_type, title, target, status, created_at) VALUES (?, ?, ?, ?, ?, 'active', ?)");
    expect(params).toEqual(["g1", "ana", "money", "Bike", 12000, now]);
  });
});

describe("goals", () => {
  it("belong to the bank of the same member and the same kind", () => {
    const goals = [
      { id: "bike", member_id: "ana", bank_type: "money" },
      { id: "game", member_id: "ana", bank_type: "screen_time" },
      { id: "kite", member_id: "ben", bank_type: "money" },
    ];
    expect(goalsForBank(goals, { member_id: "ana", type: "money" }).map(g => g.id)).toEqual(["bike"]);
  });

  it("say what is still to go in the bank's unit, and when they are reached", () => {
    expect(goalRemainingText({ target: 12000 }, { type: "money", balance: 2050 })).toBe("$99.50 to go");
    expect(goalRemainingText({ target: 120 }, { type: "screen_time", balance: 30 })).toBe("1h 30m to go");
    expect(goalRemainingText({ target: 12000 }, { type: "money", balance: 12000 })).toBe("Ready!");
  });
});

describe("what a bank and its goal say", () => {
  it("shows a bank below zero with a minus, whichever kind it is", () => {
    expect(fmtBalance({ type: "screen_time", balance: -30 })).toBe("-30m");
    expect(fmtBalance({ type: "money", balance: -30 })).toBe("-$0.30");
  });
  it("says 100% only once the goal is reached", () => {
    const at = balance => goalProgress({ target: 1000 }, { balance });
    expect([at(996), at(999), at(1000), at(1500), at(5)]).toEqual([99, 99, 100, 100, 0]);
  });
});

describe("the family overview", () => {
  let members;
  beforeEach(() => {
    members = [{ id: "mum", role: "admin" }, { id: "dad", role: "adult" }, { id: "ana", role: "child" }, { id: "ben", role: "child" }];
  });

  it("shows every child first, then only the adults who have a bank", () => {
    expect(overviewMembers(members, [{ member_id: "dad" }]).map(m => m.id)).toEqual(["ana", "ben", "dad"]);
    expect(overviewMembers(members, []).map(m => m.id)).toEqual(["ana", "ben"]);
  });

  it("names who made a transaction, or the automation that did", () => {
    const people = [{ id: "mum", name: "Mum" }];
    expect(txActorName({ actor_id: "mum", source: "manual" }, people)).toBe("Mum");
    expect(txActorName({ actor_id: "mum", source: "chores" }, people)).toBe("Chores");
    expect(txActorName({ actor_id: "mum", source: "automation" }, people)).toBe("Automation");
    expect(txActorName({ actor_id: "left", source: "manual" }, people)).toBe("Admin");
  });

  it("warns only about automations the hub runs by itself that are off", () => {
    expect(switchedOffTitles([
      { title: "Deposit money", automatic: true, state: "off" },
      { title: "Deposit minutes", automatic: true, state: "on" },
      { title: "Something optional", automatic: false, state: "off" },
    ])).toEqual(["Deposit money"]);
    expect(switchedOffTitles(null)).toEqual([]);
  });
});
