import { Document, Page, Text, View, StyleSheet, Font } from "@react-pdf/renderer";
import type { TransferList, TransferBank } from "@/lib/domain/transferList";

Font.register({
  family: "Noto Sans JP",
  fonts: [
    { src: "https://fonts.gstatic.com/s/notosansjp/v53/-F6jfjtqLzI2JPCgQBnw7HFyzSD-AsregP8VFBEj75s.ttf", fontWeight: 400 },
    { src: "https://fonts.gstatic.com/s/notosansjp/v53/-F6jfjtqLzI2JPCgQBnw7HFyzSD-AsregP8VFPYk75s.ttf", fontWeight: 700 },
  ],
});

const styles = StyleSheet.create({
  page: { padding: 36, fontFamily: "Noto Sans JP", fontSize: 8, color: "#1c2b26" },
  title: { fontSize: 18, fontWeight: 700, color: "#0b3d2e" },
  subFirst: { fontSize: 8, color: "#45534d", marginTop: 6 },
  sub: { fontSize: 8, color: "#45534d", marginTop: 2 },
  spacer: { height: 12 },
  headerRow: { flexDirection: "row", paddingVertical: 5, paddingHorizontal: 6, backgroundColor: "#0b3d2e" },
  headerText: { fontSize: 8, fontWeight: 700, color: "#f4ead0" },
  row: { flexDirection: "row", paddingVertical: 5, paddingHorizontal: 6, borderBottomWidth: 1, borderBottomColor: "#e6e1d3", alignItems: "center" },
  colCheck: { width: 22 },
  checkBox: { width: 10, height: 10, borderWidth: 1, borderColor: "#1c2b26" },
  colName: { width: 120, paddingRight: 6 },
  colBank: { flexGrow: 1, flexBasis: 0, paddingRight: 6 },
  colKind: { width: 40, color: "#45534d" },
  colDay: { width: 40, color: "#45534d" },
  colAmount: { width: 64, textAlign: "right" },
  name: {},
  bankNote: { color: "#9a3412", fontWeight: 700 },
  teamTitle: { marginTop: 10, marginBottom: 2, fontSize: 9, fontWeight: 700, color: "#0b3d2e" },
  subtotalRow: { flexDirection: "row", justifyContent: "flex-end", paddingVertical: 4, paddingHorizontal: 6 },
  subtotalText: { fontWeight: 700, color: "#45534d" },
  totalRow: { flexDirection: "row", justifyContent: "flex-end", marginTop: 10, gap: 16 },
  totalText: { fontSize: 11, fontWeight: 700, color: "#0b3d2e" },
  pending: { marginTop: 14, color: "#45534d" },
  empty: { marginTop: 10, fontSize: 10, color: "#45534d" },
});

const yen = (n: number) => `${n.toLocaleString()}円`;

function formatDay(day: string | null) {
  const m = day?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) return `${Number(m[2])}/${Number(m[3])}`;
  return day || "—";
}

function bankText(b: TransferBank) {
  const parts = [b.bankName, b.branchName, b.accountType, b.accountNumber, b.accountHolderName].filter(Boolean);
  return parts.length > 0 ? parts.join(" ") : "振込先が登録されていません";
}

export function TransferListDocument({ companyName, targetMonth, list }: { companyName: string; targetMonth: string; list: TransferList }) {
  const [y, m] = targetMonth.split("-").map(Number);
  const showTeams = list.groups.some((g) => g.teamName !== null);
  return (
    <Document>
      <Page size="A4" style={styles.page}>
        <Text style={styles.title}>振込一覧（{y}年{m}月分）</Text>
        <Text style={styles.subFirst}>{companyName}</Text>
        <View style={styles.spacer} />
        <View style={styles.headerRow} fixed>
          <Text style={[styles.colCheck, styles.headerText]}>済</Text>
          <Text style={[styles.colName, styles.headerText]}>名前</Text>
          <Text style={[styles.colBank, styles.headerText]}>振込先（初めて・変わった人だけ）</Text>
          <Text style={[styles.colKind, styles.headerText]}>種類</Text>
          <Text style={[styles.colDay, styles.headerText]}>支払日</Text>
          <Text style={[styles.colAmount, styles.headerText]}>振込金額</Text>
        </View>
        {list.rows.length === 0 ? <Text style={styles.empty}>この月に振り込む明細・請求書はまだありません。</Text> : null}
        {list.groups.map((g) => (
          <View key={g.teamName ?? "none"}>
            {/* チームを使っている会社だけ、チームの見出しと小計を出す */}
            {showTeams ? <Text style={styles.teamTitle}>{g.teamName ?? "チームなし"}</Text> : null}
            {g.rows.map((r, i) => (
              <View key={`${r.staffUserId}-${i}`} style={styles.row} wrap={false}>
                <View style={styles.colCheck}>
                  <View style={styles.checkBox} />
                </View>
                <Text style={[styles.colName, styles.name]}>{r.name}</Text>
                <Text style={[styles.colBank, styles.bankNote]}>
                  {r.bankNote ? `${r.bankNote.reason === "FIRST" ? "初めて：" : "変更："}${bankText(r.bankNote.bank)}` : ""}
                </Text>
                <Text style={styles.colKind}>{r.kind === "SALARY" ? "給料" : "請求書"}</Text>
                <Text style={styles.colDay}>{formatDay(r.paymentDay)}</Text>
                <Text style={styles.colAmount}>{yen(r.amount)}</Text>
              </View>
            ))}
            {showTeams ? (
              <View style={styles.subtotalRow}>
                <Text style={styles.subtotalText}>
                  {g.rows.length}件　小計 {yen(g.total)}
                </Text>
              </View>
            ) : null}
          </View>
        ))}
        <View style={styles.totalRow}>
          <Text style={styles.totalText}>{list.rows.length}件</Text>
          <Text style={styles.totalText}>合計 {yen(list.total)}</Text>
        </View>
        {list.pendingNames.length > 0 ? (
          <Text style={styles.pending}>まだ発行・承認していない分があります（この一覧には入っていません）：{list.pendingNames.map((n) => `${n}さん`).join("、")}</Text>
        ) : null}
      </Page>
    </Document>
  );
}
