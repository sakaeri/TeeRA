// 「A社の人だが、自分のチームや自分のことではない」時に、それでもできてよい操作（決まり）。
// 他社の人・依頼主・ログインしていない人には、例外はほとんど無い。
// ここに無い操作ができてしまうと「穴」として出る。わざとできるようにした時だけ、ここに足す

export const LEADER = "チームリーダーは、自分のチームのシフトの作成・管理ができる";
const SHARED = "やること・管理メモは、会社の管理画面に入れる人みんなで使う";
export const ALLOWED = {
  "依頼主Cの管理者": { createCompanyAnnouncementAction: "依頼主のお知らせは、来てもらっている派遣スタッフにも届く" },
  "A社の別チームのマネージャー": {
    resolveTodoAction: SHARED, reopenTodoAction: SHARED, addTodoCommentAction: SHARED,
    addManagerNoteAction: SHARED, setManagerNoteTitleAction: SHARED, deleteManagerNoteAction: SHARED,
    listAllowanceOptionsAction: "手当の一覧は、シフトを作る人みんなが使う",
    assignExistingTemplateAction: "契約書のひな形は会社で共通。自分のチームのスタッフには出せる",
  },
  "A社の一般スタッフ": {
    loadContractConsentAction: "自分の契約書",
    redeemPromoItemAction: "自分の会社の交換品と交換できる",
    setPromoFavoriteAction: "自分の会社の交換品をお気に入りにできる",
  },
  "A社のリーダー": {
    resolveTodoAction: SHARED, reopenTodoAction: SHARED, addTodoCommentAction: SHARED,
    listAllowanceOptionsAction: LEADER, setShiftAllowancesAction: LEADER, getWorkReportDetailAction: LEADER,
    createAssignedShiftAction: LEADER, updateShiftTimeAction: LEADER, bulkUpdateShiftTimesAction: LEADER, deleteShiftAction: LEADER,
    previewShiftCancellationAction: LEADER, cancelShiftAction: LEADER, setCancellationNoteAction: LEADER, listTransferTargetsAction: LEADER, transferShiftAction: LEADER,
    createPublicRecruitmentAction: LEADER, updateMaxEntriesAction: LEADER, closeRecruitmentsAction: LEADER, deleteRecruitmentAction: LEADER, assignStaffToRecruitmentAction: LEADER,
    addRecruitmentAnnouncementAction: LEADER, deleteRecruitmentAnnouncementAction: LEADER,
    acknowledgeOffRequestAction: LEADER, dismissOffRequestAction: LEADER, dismissShiftRequestAction: LEADER, registerPlacementTaskNameAction: LEADER,
    enterWorkReportByCompanyAction: LEADER, enterWorkReportsByCompanyAction: LEADER, getCompanyEntryOptionsAction: LEADER,
  },
};

// 正しい人が呼んでも、この確認の中では効かない操作（理由つき）。それ以外の操作が効かなくなったら、確認になっていないので失敗にする
export const NO_EFFECT = {
  saveRecruitmentPublicDraftAction: "一般公開の募集は今は止めている",
  listStaffRateNameMismatchesAction: "業務内容の書き間違いが無いので、空の一覧が返る",
  setPlanCancellationAction: "Stripeにつながらない",
};

// 普段の「正しい人」（会社の操作＝A-admin、スタッフの操作＝A-staff1）ではない操作
export const OWNER = {
  startUnscheduledWorkAction: "A-con", saveStaffInvoiceAction: "A-con", consentToElectronicPayslipAction: "A-con",
};
