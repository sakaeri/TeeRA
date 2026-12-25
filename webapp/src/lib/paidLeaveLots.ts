// 有給休暇の持ち越しの計算。付与した分ごとに期限（付与から2年。労働基準法115条の時効）を持ち、使った分は期限の近い方から引く。
// 履歴（PaidLeaveEvent）だけから毎回計算し直すので、期限が切れた後に、期限の前に使った分を記録しても正しく直る

const DAY_MS = 86400_000;

export type PaidLeaveLedgerEvent = {
  type: string;
  days: number;
  createdAt: Date;
  // 付与・増やす訂正：この日から使えない（最後に使える日の翌日）。空なら記録した日の2年後
  expiresOn: Date | null;
  // 使用：使った月の初日（給料明細の対象期間の初め）。空なら記録した日
  usedFrom: Date | null;
};

export type PaidLeaveLot = { days: number; expiresOn: Date };

export function twoYearsAfter(d: Date) {
  const r = new Date(d);
  r.setUTCFullYear(r.getUTCFullYear() + 2);
  return r;
}

const jstDay = (d: Date) => new Date(`${new Date(d.getTime() + 9 * 3600e3).toISOString().slice(0, 10)}T00:00:00.000Z`);

export function lotExpiry(e: Pick<PaidLeaveLedgerEvent, "createdAt" | "expiresOn">) {
  return e.expiresOn ?? twoYearsAfter(jstDay(e.createdAt));
}

// 期限の近い順に days 日を引く（usable に合う分だけ）。引き切れなかった日数を返す
function take(lots: PaidLeaveLot[], days: number, usable: (lot: PaidLeaveLot) => boolean) {
  for (const lot of lots) {
    if (days <= 0) break;
    if (!usable(lot)) continue;
    const n = Math.min(lot.days, days);
    lot.days -= n;
    days -= n;
  }
  return days;
}

export function computePaidLeaveLots(events: PaidLeaveLedgerEvent[], today: Date) {
  const lots: PaidLeaveLot[] = [];
  const uses: { date: Date; days: number; slip: boolean }[] = [];
  const returns: { date: Date; days: number; event: PaidLeaveLedgerEvent }[] = [];
  for (const e of events) {
    const date = e.usedFrom ?? jstDay(e.createdAt);
    if (e.type === "GRANT" || (e.type === "ADJUST" && e.days > 0)) lots.push({ days: e.days, expiresOn: lotExpiry(e) });
    else if (e.type === "ADJUST") uses.push({ date, days: -e.days, slip: false });
    else if (e.type === "USE" && e.days < 0) uses.push({ date, days: -e.days, slip: true });
    else if (e.type === "USE") returns.push({ date, days: e.days, event: e });
  }
  // 給料明細の使用日数を減らした分は、同じ月（無ければ新しい方）の使用を取り消す
  uses.sort((a, b) => a.date.getTime() - b.date.getTime());
  for (const r of returns) {
    const cancelable = uses.filter((u) => u.slip);
    const same = cancelable.filter((u) => u.date.getTime() === r.date.getTime());
    let left = r.days;
    for (const u of [...same, ...cancelable.filter((u) => !same.includes(u)).reverse()]) {
      const n = Math.min(u.days, left);
      u.days -= n;
      left -= n;
    }
    if (left > 0) lots.push({ days: left, expiresOn: lotExpiry(r.event) });
  }
  lots.sort((a, b) => a.expiresOn.getTime() - b.expiresOn.getTime());
  for (const u of uses) take(lots, u.days, (lot) => lot.expiresOn > u.date);
  const live = lots.filter((l) => l.days > 0 && l.expiresOn > today);
  const expiredDays = lots.filter((l) => l.expiresOn <= today).reduce((sum, l) => sum + l.days, 0);
  return { lots, live, expiredDays };
}

// 申請中・確定済みで、まだ給料明細に入っていない休みの分を先に引いた、これから使える分。
// 休む日ごとに期限を見て引くので、期限の前に休んだ分を、期限が切れた後の残りから引くことはない
export function paidLeaveLotsAfterReserved(events: PaidLeaveLedgerEvent[], reservedDates: string[], today: Date) {
  const { lots } = computePaidLeaveLots(events, today);
  for (const d of [...reservedDates].sort()) {
    const day = new Date(`${d}T00:00:00.000Z`);
    take(lots, 1, (lot) => lot.expiresOn > day);
  }
  return lots.filter((l) => l.days > 0 && l.expiresOn > today);
}

// 申請した日のうち、期限の都合で有給を使えない最初の日（全部使えれば null）
export function firstDateWithoutPaidLeave(live: PaidLeaveLot[], dates: string[]) {
  const lots = live.map((l) => ({ ...l }));
  for (const d of [...new Set(dates)].sort()) {
    const day = new Date(`${d}T00:00:00.000Z`);
    if (take(lots, 1, (lot) => lot.expiresOn > day) > 0) return d;
  }
  return null;
}

// もうすぐ（90日以内に）期限が切れる分。lastDay は最後に使える日
export function expiringSoon(live: PaidLeaveLot[], today: Date) {
  const first = live[0];
  if (!first || first.expiresOn.getTime() - today.getTime() > 90 * DAY_MS) return null;
  const days = live.filter((l) => l.expiresOn.getTime() === first.expiresOn.getTime()).reduce((sum, l) => sum + l.days, 0);
  return { days, lastDay: lastUsableDay(first.expiresOn) };
}

export const lastUsableDay = (expiresOn: Date) => new Date(expiresOn.getTime() - DAY_MS).toISOString().slice(0, 10);
