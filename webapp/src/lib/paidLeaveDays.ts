// 有給の日数は1日単位（データベースも整数で持つ）。小数のまま保存すると、残日数だけが減って明細には0日と残ってしまう
export function isWholeDays(value: number) {
  return Number.isInteger(value) && value >= 0 && value <= 366;
}
