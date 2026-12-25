// 「見えてよいもの」の決まり。A社の人・A社の取引先が、A社のどの種類のものを、どの画面で見てよいか。
//   kinds：種類（scripts/guards/_world.mjs の secret の名前）
//   pages：画面・読み込みの名前（省略＝どこでも）　at：画面の中の場所と、開いた時のURL（省略＝どこでも）
// 他社（B社）の人には、何も無い。ここに無いものが見えると「穴」として出る

const TEMPLATES = { kinds: /^(契約書|契約の業務|業務委託契約|契約のひな形|書面の契約|給料の単価)$/, pages: /^company(\/roster)?$/, at: /[tT]emplates\.|awaitingConsentStaff|staff\.contractLabel/ };
const ALLOWANCES = { kinds: /^手当/, pages: /^(staff|listAllowanceOptionsAction|getWorkReportDetailAction|getCompanyEntryOptionsAction|getPastWorkOptionsAction|company\/(settings|calendar))/ };
const PROMO = { kinds: /^交換品/, pages: /^(company|staff\/points)$/ };

export const PAGE_RULES = {
  "依頼主Cの管理者": [
    // 自社の現場の、派遣スタッフの名前と業務報告（承認する）
    { kinds: /^(スタッフ2|報告のコメント：c-|やりとり：c-|差し戻し：c-)$/, pages: /^(company|company\/(calendar|settings)|getWorkReportDetailAction)$/ },
    // 派遣会社の詳細（自社との取引の分）
    { kinds: /^(依頼主の住所|スタッフ2|報告のコメント：c-|請求の単価)$/, pages: /^getClientMonthDetailAction$/, at: /^\.(clientAddress|days|placementRates|placements|pendingReports|clientCancelRule).*A-rel-client/ },
  ],
  "A社の別チームのマネージャー": [
    // 自分のチーム（team2）の分
    { kinds: /^(スタッフ2$|.*：c-$)/ },
    { kinds: /^給料の単価$/, pages: /payroll|Salary|Slip|StaffInvoice/i, at: /staff2|A-c-/ },
    { kinds: /./, pages: /^getStaffMonthDetailAction$/, at: /"A-staff2"/ },
    { kinds: /^請求の単価$/, pages: /^previewShiftCancellationAction$/, at: /A-c-/ },
    // 会社で共通のもの
    { kinds: /^(やること|管理メモ|添付)/, pages: /^company$/, at: /Todos\.|ManagerNotes/ },
    { kinds: /^募集/, pages: /^company\/calendar$/, at: /recruitments/ },
    { kinds: /^(仮の依頼主|使っていない依頼主)$/, at: /recruitments\.clientName|contractClients|allowanceTargets|name|label/i },
    { kinds: /^(経費|控除)/, pages: /^company\/finance$/, at: /presets|deductions/ },
    { kinds: /^A-(file-todo|att-manager|att-ann|c-file)$/ },
    TEMPLATES, ALLOWANCES, PROMO,
  ],
  "A社のリーダー": [
    // 自分のチーム（team1）のシフト。給料・請求・契約は見えない
    { kinds: /^(スタッフ1|業務委託のスタッフ|仮の依頼主|使っていない依頼主|希望のメモ|希望のメモ：d-|キャンセルのメモ|キャンセルのメモ：d-)$/, pages: /^company\/calendar$/ },
    { kinds: /^(スタッフ1|仮の依頼主|使っていない依頼主|(報告のコメント|やりとり|差し戻し|キャンセルのメモ)(：d-)?)$/, pages: /^(getWorkReportDetailAction|listTransferTargetsAction|previewShiftCancellationAction)$/ },
    // 取り消す時のキャンセル料の目安
    { kinds: /^請求の単価$/, pages: /^previewShiftCancellationAction$/ },
    { kinds: /^募集/, pages: /^company\/calendar$/ },
    { kinds: /^A-(file-todo|att-ann)$/ },
    ALLOWANCES, PROMO,
  ],
  "A社の一般スタッフ": [
    // 自分（staff2）の分。社内メモ・管理メモは見えない
    { kinds: /^スタッフ2$/ },
    { kinds: /^(お知らせ|添付|報告のコメント|差し戻し|やりとり|希望のメモ|募集|スタッフに共有)：c-$/, pages: /^staff/ },
    { kinds: /^(契約書|契約の業務|住所|口座|給料の単価)$/, pages: /^(staff\/contracts|loadContractConsentAction)/ },
    { kinds: /^A-c-file$/ },
    ALLOWANCES, PROMO,
  ],
};
