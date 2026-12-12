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
  page: { padding: 36, fontFamily: "Noto Sans JP", fontSize: 10, color: "#1c2b26" },
  title: { fontSize: 18, fontWeight: 700, color: "#0b3d2e" },
  subFirst: { fontSize: 9, color: "#45534d", marginTop: 6 },
  sub: { fontSize: 9, color: "#45534d", marginTop: 2 },
  spacer: { height: 12 },
  headerRow: { flexDirection: "row", paddingVertical: 5, paddingHorizontal: 6, backgroundColor: "#0b3d2e" },
  headerText: { fontSize: 9, fontWeight: 700, color: "#f4ead0" },
  row: { flexDirection: "row", paddingVertical: 7, paddingHorizontal: 6, borderBottomWidth: 1, borderBottomColor: "#e6e1d3", alignItems: "flex-start" },
  colCheck: { width: 26 },
  checkBox: { width: 12, height: 12, borderWidth: 1, borderColor: "#1c2b26", marginTop: 1 },
  colName: { flexGrow: 1, flexBasis: 0 },
  colKind: { width: 56, color: "#45534d", fontSize: 9 },
  colDay: { width: 70, color: "#45534d", fontSize: 9 },
  colAmount: { width: 90, textAlign: "right" },
  name: { fontSize: 11 },
  bankNote: { marginTop: 3, fontSize: 9, color: "#9a3412", fontWeight: 700 },
  totalRow: { flexDirection: "row", justifyContent: "flex-end", marginTop: 10, gap: 16 },
  totalText: { fontSize: 12, fontWeight: 700, color: "#0b3d2e" },
  pending: { marginTop: 16, fontSize: 9, color: "#45534d" },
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
  return (
    <Document>
      <Page size="A4" style={styles.page}>
        <Text style={styles.title}>振込一覧（{y}年{m}月分）</Text>
        <Text style={styles.subFirst}>{companyName}</Text>
        <Text style={styles.sub}>振り込んだら左の□にチェックしてください。</Text>
        <Text style={styles.sub}>振込先は、初めての人と前回から変わった人だけ載せています。</Text>
        <View style={styles.spacer} />
        <View style={styles.headerRow} fixed>
          <Text style={[styles.colCheck, styles.headerText]}>済</Text>
          <Text style={[styles.colName, styles.headerText]}>名前</Text>
          <Text style={[styles.colKind, styles.headerText]}>種類</Text>
          <Text style={[styles.colDay, styles.headerText]}>支払日</Text>
          <Text style={[styles.colAmount, styles.headerText]}>振込金額</Text>
        </View>
        {list.rows.length === 0 ? <Text style={styles.empty}>この月に振り込む明細・請求書はまだありません。</Text> : null}
        {list.rows.map((r, i) => (
          <View key={`${r.staffUserId}-${i}`} style={styles.row} wrap={false}>
            <View style={styles.colCheck}>
              <View style={styles.checkBox} />
            </View>
            <View style={styles.colName}>
              <Text style={styles.name}>{r.name}</Text>
              {r.bankNote ? (
                <Text style={styles.bankNote}>
                  {r.bankNote.reason === "FIRST" ? "初めての振込：" : "振込先が変わりました："}
                  {bankText(r.bankNote.bank)}
                </Text>
              ) : null}
            </View>
            <Text style={styles.colKind}>{r.kind === "SALARY" ? "給料" : "請求書"}</Text>
            <Text style={styles.colDay}>{formatDay(r.paymentDay)}</Text>
            <Text style={styles.colAmount}>{yen(r.amount)}</Text>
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
