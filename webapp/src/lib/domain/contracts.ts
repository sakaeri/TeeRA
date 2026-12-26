import "server-only";
import { missingRequiredDocuments } from "@/lib/requiredDocuments";
import { prisma } from "@/lib/prisma";
import { syncProvisionalHireDate } from "@/lib/domain/paidLeave";
import { todayJst } from "@/lib/date";
import { buildContractDocument, hashContractConsent } from "@/lib/contractDocument";
import { workplaceTaskKey } from "@/lib/workplaceTaskNames";
import type {
  EmploymentType,
  WorkplaceType,
  ContractScheduleType,
  ContractPeriodType,
  WageType,
} from "@/generated/prisma/enums";

export type TemplateInput = {
  companyId: string;
  title: string;
  employmentType: EmploymentType;
  workplaceType: WorkplaceType;
  companyRelationshipId?: string;
  workplaceNote?: string;
  jobDescription: string;
  scheduleType: ContractScheduleType;
  workStartTime?: string;
  workEndTime?: string;
  actualWorkMinutes?: number;
  breakMinutes?: number;
  hasOvertime: boolean;
  overtimeNote?: string;
  // この契約で身分証・振込先の提出を必須にするか（省略時は必須）
  requireIdDocument?: boolean;
  requireBankInfo?: boolean;
  fixedWeekdays: number[];
  shiftPatternNote?: string;
  restNote?: string;
  wageType: WageType;
  wageAmount: number;
  paymentClosingDay?: string;
  paymentDay?: string;
  paymentMethod?: string;
  contractPeriodType: ContractPeriodType;
  contractStartDate: Date;
  contractEndDate?: Date;
  hasRenewal: boolean;
  probationPeriodNote?: string;
  extraItems: { label: string; value: string }[];
};

function assertPositiveAmount(amount: number) {
  // 金額は円の整数だけ
  if (!Number.isInteger(amount) || amount <= 0) throw new Error("invalid_wage_amount");
}

export async function listTemplates(companyId: string) {
  const templates = await prisma.contractTemplate.findMany({
    // 契約の記録を残すためにしまったもの（deleteTemplate参照）は出さない
    where: { companyId, status: { not: "ARCHIVED" } },
    include: {
      staffContracts: { include: { staff: true } },
      companyRelationship: { include: { clientCompany: true } },
    },
    orderBy: { createdAt: "desc" },
  });
  // 契約が終わった人だけのテンプレートも、編集は複製になる（updateOrDuplicateTemplateと同じ条件）
  return templates.map((t) => ({ ...t, status: t.staffContracts.length > 0 ? ("LOCKED" as const) : t.status }));
}

// このテンプレートで契約中の人の名前。チームのマネージャーには、自分のチームの人の名前だけ出し、
// ほかは人数だけにする（テンプレートには賃金が載っているので、名前があると別チームの人の給料が分かってしまう）
export function contractedStaffNames(
  template: { staffContracts: { status: string; staffUserId: string; staff: { name: string } }[] },
  visibleStaffIds: Set<string> | null,
) {
  const live = template.staffContracts.filter((c) => c.status !== "ENDED");
  const visible = live.filter((c) => !visibleStaffIds || visibleStaffIds.has(c.staffUserId));
  const others = live.length - visible.length;
  return [...visible.map((c) => c.staff.name), ...(others > 0 ? [`ほかのチーム${others}人`] : [])];
}

// テンプレートの選択肢の並び：契約中（確認待ちを含む）の人数が多い順 → 最近使った順 → 新しい順
export function sortTemplatesByUsage<
  T extends { createdAt: Date; staffContracts: { status: string; createdAt: Date }[] },
>(templates: T[]) {
  const usage = (t: T) => ({
    live: t.staffContracts.filter((c) => c.status === "ACTIVE" || c.status === "PENDING_CONSENT").length,
    lastUsed: Math.max(0, ...t.staffContracts.map((c) => c.createdAt.getTime())),
  });
  return templates.sort((a, b) => {
    const ua = usage(a);
    const ub = usage(b);
    return ub.live - ua.live || ub.lastUsed - ua.lastUsed || b.createdAt.getTime() - a.createdAt.getTime();
  });
}

export async function createTemplate(input: TemplateInput) {
  assertPositiveAmount(input.wageAmount);
  return prisma.contractTemplate.create({ data: { ...input, extraItems: input.extraItems } });
}

// 終了した契約も数える：過去の給料計算・契約の内容はテンプレートの賃金の種類や業務内容を見るので、
// 契約した人が1人でもいたテンプレートは、あとから中身を書き換えたり消したりしない
async function countContracts(templateId: string) {
  return prisma.staffContract.count({ where: { templateId } });
}

export async function recomputeTemplateLock(templateId: string) {
  const count = await countContracts(templateId);
  const template = await prisma.contractTemplate.findUniqueOrThrow({ where: { id: templateId } });
  if (template.status === "ARCHIVED") return;
  await prisma.contractTemplate.update({
    where: { id: templateId },
    data: { status: count > 0 ? "LOCKED" : "ACTIVE" },
  });
}

// 編集: a LOCKED template (>=1 contracted staff) cannot be mutated — editing
// instead creates a titled duplicate, preserving the original's history
// (chat10). Templates with 0 contracted staff can be edited/deleted directly.
export async function updateOrDuplicateTemplate(params: {
  templateId: string;
  changes: Partial<TemplateInput>;
  duplicateTitle?: string;
}) {
  if (params.changes.wageAmount !== undefined) assertPositiveAmount(params.changes.wageAmount);

  const template = await prisma.contractTemplate.findUniqueOrThrow({
    where: { id: params.templateId },
  });

  if (template.status === "LOCKED" || (await countContracts(template.id)) > 0) {
    const {
      id: _id,
      createdAt: _c,
      updatedAt: _u,
      status: _s,
      parentTemplateId: _p,
      extraItems,
      ...rest
    } = template;
    return prisma.contractTemplate.create({
      data: {
        ...rest,
        extraItems: (extraItems as { label: string; value: string }[] | null) ?? [],
        ...params.changes,
        title: params.duplicateTitle ?? `${template.title}（複製）`,
        parentTemplateId: template.id,
        status: "ACTIVE",
      },
    });
  }

  return prisma.contractTemplate.update({
    where: { id: template.id },
    data: params.changes,
  });
}

// 契約した人がいたテンプレートは、消すと契約の記録（同意・基本給の履歴）まで消えてしまうので、一覧から外すだけにする
export async function deleteTemplate(templateId: string) {
  const live = await prisma.staffContract.count({ where: { templateId, status: { in: ["PENDING_CONSENT", "ACTIVE"] } } });
  if (live > 0) throw new Error("template_has_contracted_staff");
  if ((await countContracts(templateId)) > 0) {
    await prisma.contractTemplate.update({ where: { id: templateId }, data: { status: "ARCHIVED" } });
    return;
  }
  await prisma.contractTemplate.delete({ where: { id: templateId } });
}

// 管理者が契約書を用意する: スタッフが自由にテンプレートを選んで即時契約
// できてしまうと、エリアごとに単価が違うようなケースで誤ったテンプレートを
// 選んでも取り消せない、という事故につながるため、スタッフの自己選択は廃止
// した。契約はここで「確認待ち（PENDING_CONSENT）」として作成し、本人が
// 内容を確認して同意するまではACTIVEにしない（consentStaffContract参照）。
// wageAmountSnapshotは同意時点ではなく生成時点の金額を記録するが、テンプ
// レートは生成と同時にLOCKEDになり以後編集できないため、本人が実際に見て
// 同意する内容と乖離することはない。
// contractStartDateを省略するとテンプレート自身の契約開始日を使う。同じ
// テンプレートを複数人で共有する場合（assignExistingTemplate参照）は人に
// よって開始日が違うことがあるため、個別に指定できるようにしてある。
export async function startStaffContract(params: { templateId: string; staffUserId: string; contractStartDate?: Date }) {
  const contract = await prisma.$transaction(async (tx) => {
    // 同じテンプレート×スタッフへのリクエストが別タブ/2人の管理者から
    // ほぼ同時に来た場合、重複したPENDING_CONSENT契約が作られてしまう
    // （スタッフ側の同意ウィザードも二重に出てしまう）のを防ぐため、この
    // 組み合わせに対するトランザクションスコープのアドバイザリロックを
    // 取ってから確認する。後勝ちの呼び出しは先勝ちのCOMMIT後にロックが
    // 解放されてから既存の契約を見つけ、新規作成せずそれを返す。
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${params.templateId} || ':' || ${params.staffUserId}))`;

    const existing = await tx.staffContract.findFirst({
      where: { templateId: params.templateId, staffUserId: params.staffUserId, status: "PENDING_CONSENT" },
    });
    if (existing) return existing;

    const template = await tx.contractTemplate.findUniqueOrThrow({ where: { id: params.templateId } });
    const contractStartDate = params.contractStartDate ?? template.contractStartDate;

    return tx.staffContract.create({
      data: {
        templateId: template.id,
        staffUserId: params.staffUserId,
        wageAmountSnapshot: template.wageAmount,
        contractStartDate,
        contractEndDate: template.contractEndDate,
        status: "PENDING_CONSENT",
        wageVersions: {
          create: { wageAmount: template.wageAmount, effectiveFrom: contractStartDate },
        },
      },
    });
  });

  await recomputeTemplateLock(contract.templateId);
  return contract;
}

// 「アップロードのみ」専用の軽量テンプレート入力。契約書本文の見た目にしか
// 関わらない項目（勤務形態・スケジュール区分・契約期間区分など）は、既に
// 署名済みの書面そのものが正式な記録なのでアプリ側で再現する必要が無く、
// 給与計算に要る最小限（雇用形態・業務内容・基本給・契約開始日）だけを
// 入力させる。
export type UploadOnlyTemplateInput = {
  companyId: string;
  title: string;
  employmentType: EmploymentType;
  jobDescription: string;
  wageType: WageType;
  wageAmount: number;
  contractStartDate: Date;
};

export async function createUploadOnlyTemplate(input: UploadOnlyTemplateInput) {
  assertPositiveAmount(input.wageAmount);
  return prisma.contractTemplate.create({
    data: {
      companyId: input.companyId,
      title: input.title,
      employmentType: input.employmentType,
      jobDescription: input.jobDescription,
      wageType: input.wageType,
      wageAmount: input.wageAmount,
      contractStartDate: input.contractStartDate,
      hasOvertime: false,
      fixedWeekdays: [],
      hasRenewal: false,
      extraItems: [],
      isUploadOnly: true,
    },
  });
}

export async function listUploadOnlyTemplates(companyId: string) {
  return prisma.contractTemplate.findMany({
    where: { companyId, isUploadOnly: true, status: { not: "ARCHIVED" } },
    orderBy: { createdAt: "desc" },
  });
}

// 「アップロードのみ」経路: 既に書面で契約済みのスタッフ向け。本人への
// デジタル同意（PENDING_CONSENT→consentStaffContract）は求めず、添付した
// 署名済み書面のURLを記録して即座にACTIVEにする。氏名は名簿の氏名で足りる
// ため記録しない（紛争時は添付した署名済み書面そのものを確認すればよい）。
// 住所・電話番号は任意 — 後からスタッフ詳細の各タブで入力しても構わない。
export async function startStaffContractFromUpload(params: {
  templateId: string;
  staffUserId: string;
  contractStartDate?: Date;
  uploadedDocumentUrl: string;
  partyAddress?: string;
  partyPhoneNumber?: string;
}) {
  const contract = await prisma.$transaction(async (tx) => {
    const template = await tx.contractTemplate.findUniqueOrThrow({ where: { id: params.templateId } });
    const contractStartDate = params.contractStartDate ?? template.contractStartDate;

    return tx.staffContract.create({
      data: {
        templateId: template.id,
        staffUserId: params.staffUserId,
        wageAmountSnapshot: template.wageAmount,
        contractStartDate,
        contractEndDate: template.contractEndDate,
        status: "ACTIVE",
        consentedAt: new Date(),
        uploadedDocumentUrl: params.uploadedDocumentUrl,
        partyAddress: params.partyAddress || undefined,
        partyPhoneNumber: params.partyPhoneNumber || undefined,
        wageVersions: {
          create: { wageAmount: template.wageAmount, effectiveFrom: contractStartDate },
        },
      },
    });
  });

  await recomputeTemplateLock(contract.templateId);
  const { companyId } = await prisma.contractTemplate.findUniqueOrThrow({ where: { id: contract.templateId }, select: { companyId: true } });
  await syncProvisionalHireDate(companyId, params.staffUserId);
  return contract;
}

// ダッシュボードの「契約書を生成」のアップロードのみ版。専用の軽量テンプ
// レート（isUploadOnly=true、再利用可能）を作ってから、
// startStaffContractFromUploadで即時ACTIVEにする。
export async function generateStaffContractFromNewTemplateViaUpload(params: {
  companyId: string;
  staffUserId: string;
  templateInput: Omit<UploadOnlyTemplateInput, "companyId">;
  uploadedDocumentUrl: string;
  partyAddress?: string;
  partyPhoneNumber?: string;
}) {
  const template = await createUploadOnlyTemplate({ ...params.templateInput, companyId: params.companyId });
  return startStaffContractFromUpload({
    templateId: template.id,
    staffUserId: params.staffUserId,
    uploadedDocumentUrl: params.uploadedDocumentUrl,
    partyAddress: params.partyAddress,
    partyPhoneNumber: params.partyPhoneNumber,
  });
}

// 「そのまま契約する」経路: 内容を複製・編集せず、既存のテンプレートを
// そのまま別のスタッフにも割り当てる。LOCKED（既に誰か契約中）でも使える
// — 内容を変えないなら複製する必要が無く、1つのテンプレートを複数人で
// 共有できる（設定画面の「契約中」欄に複数名が並ぶ）。
export async function assignExistingTemplate(params: { templateId: string; staffUserId: string; contractStartDate: Date }) {
  return startStaffContract(params);
}

// スタッフ本人が確認待ちの契約書の内容を確認し、同意する。ここで初めて
// ACTIVEになり、稼働・給与計算の対象になる（payroll.tsはPENDING_CONSENTの
// 契約を計算に使わない）。氏名・住所・電話番号は契約書の全文を読んだ
// その場で本人が入力したものをスナップショットとして記録する（署名代わり）。
export async function consentStaffContract(params: {
  staffContractId: string;
  staffUserId: string;
  partyName: string;
  partyAddress: string;
  partyPhoneNumber: string;
  // 同意の記録（接続元・端末）。アクション側でリクエストヘッダーから取る
  ip: string | null;
  userAgent: string | null;
}) {
  // 氏名・住所・電話番号は同意の記録なので、空のままでは同意にしない
  if (!params.partyName?.trim() || !params.partyAddress?.trim() || !params.partyPhoneNumber?.trim()) {
    throw new Error("party_info_required");
  }
  const contract = await prisma.staffContract.findFirstOrThrow({
    where: { id: params.staffContractId, staffUserId: params.staffUserId, status: "PENDING_CONSENT" },
    include: { template: { include: { company: true } }, staff: true },
  });
  // この契約書で必須にしている身分証・振込先が出るまでは同意できない
  const membership = await prisma.companyMembership.findUnique({
    where: { userId_companyId: { userId: params.staffUserId, companyId: contract.template.companyId } },
  });
  if (membership && missingRequiredDocuments(membership, contract.template).length > 0) {
    throw new Error("documents_required");
  }
  const consentedAt = new Date();
  // 同意した時点の契約書の内容をそのまま残し、内容＋同意日時のハッシュを取る
  const document = buildContractDocument({
    company: { name: contract.template.company.name, address: contract.template.company.address },
    party: { name: params.partyName, address: params.partyAddress, phoneNumber: params.partyPhoneNumber },
    template: contract.template,
    wageAmount: contract.wageAmountSnapshot,
    contractStartDate: (contract.contractStartDate ?? contract.template.contractStartDate).toISOString().slice(0, 10),
    contractEndDate: (contract.contractEndDate ?? contract.template.contractEndDate)?.toISOString().slice(0, 10) ?? null,
  });
  const consented = await prisma.staffContract.update({
    where: { id: contract.id },
    data: {
      status: "ACTIVE",
      consentedAt,
      partyName: params.partyName,
      partyAddress: params.partyAddress,
      partyPhoneNumber: params.partyPhoneNumber,
      consentSnapshot: document,
      consentHash: hashContractConsent(document, consentedAt.toISOString()),
      consentIp: params.ip,
      consentUserAgent: params.userAgent,
      consentEmail: contract.staff.email,
      consentEmailVerified: contract.staff.emailVerified,
    },
  });
  await syncProvisionalHireDate(contract.template.companyId, params.staffUserId);
  return consented;
}

// ダッシュボードの「契約書を生成」: an admin duplicates a template (pre-filled
// into the same create/edit/preview form used for templates), edits any
// field freely for this one staff member (wage, dates, etc.), and the result
// is saved as its own new ContractTemplate rather than mutating the base one
// — consistent with how editing a LOCKED template already always duplicates.
export async function generateStaffContractFromNewTemplate(params: {
  companyId: string;
  staffUserId: string;
  templateInput: Omit<TemplateInput, "companyId">;
}) {
  const template = await createTemplate({ ...params.templateInput, companyId: params.companyId });
  return startStaffContract({ templateId: template.id, staffUserId: params.staffUserId });
}

// 終了する: 本来の契約終了日より前に手動終了した場合、記録上の契約期間が
// 実態とズレたままにならないよう、終了日を「今日」に前倒しする（元の終了日
// が今日より前ならそのまま。給与計算はcontractEndDateで日付ごとに契約を
// 解決するため、ここがズレると過去分の計算に影響する）。
export async function endStaffContract(params: { staffContractId: string; noticeGivenAt: Date | null }) {
  const existing = await prisma.staffContract.findUniqueOrThrow({ where: { id: params.staffContractId } });
  const today = new Date(`${todayJst()}T00:00:00.000Z`);
  const contractEndDate = existing.contractEndDate && existing.contractEndDate < today ? existing.contractEndDate : today;

  const contract = await prisma.staffContract.update({
    where: { id: params.staffContractId },
    data: { status: "ENDED", noticeGivenAt: params.noticeGivenAt, contractEndDate },
  });
  await recomputeTemplateLock(contract.templateId);
  return contract;
}

// 業務内容単価と同じ「開始日付きバージョンを積む」方式で、指定日時点の
// 金額を1つ選ぶ純粋関数。基本給は「単価未設定」に戻ることが無い（雇用契約に
// は常に何らかの基本給がある）ため、resolveRateVersionと違ってnullマーカー
// の考慮は不要 — 常に最新の該当バージョンを返す。
// 同じ開始日のものが2つある時（金額を入れ直した時）は、後から入れた方を使う。
export function resolveContractWageVersion<T extends { wageAmount: number; effectiveFrom: Date; createdAt: Date }>(
  versions: T[],
  asOf: Date,
): T | null {
  let best: T | null = null;
  for (const v of versions) {
    if (v.effectiveFrom > asOf) continue;
    if (
      !best ||
      v.effectiveFrom > best.effectiveFrom ||
      (v.effectiveFrom.getTime() === best.effectiveFrom.getTime() && v.createdAt > best.createdAt)
    ) {
      best = v;
    }
  }
  return best;
}

// 単価・基本給の「履歴」表示から、作成時点に自動で積まれる最初の1件（改定
// ではなく初期値）を取り除く純粋関数。effectiveFromの並び順はクエリごとに
// asc/desc/未指定とまちまちなため、位置ではなくcreatedAtが最も古い1件を
// 探して除く（同日に複数バージョンを積んでも、実際に改定した行は残る）。
export function excludeBaselineVersion<T extends { createdAt: Date }>(versions: T[]): T[] {
  if (versions.length <= 1) return [];
  let baseline = versions[0];
  for (const v of versions) {
    if (v.createdAt < baseline.createdAt) baseline = v;
  }
  return versions.filter((v) => v !== baseline);
}

// 基本給の改定 — 業務内容単価と同じ「上書きせず開始日付きバージョンを積む
// ＋お知らせ」運用。契約書を結び直す（同意）フローは使わず、指定日から
// 新しい金額が有効になり、スタッフには非ブロッキングのお知らせだけを送る。
// 月給は日単位で変動する意味が薄いため、月初（1日）からの改定のみ許可する。
export async function addStaffContractWageVersion(params: {
  staffContractId: string;
  wageAmount: number;
  effectiveFrom: Date;
  createdByUserId: string;
}) {
  assertPositiveAmount(params.wageAmount);
  const contract = await prisma.staffContract.findUniqueOrThrow({
    where: { id: params.staffContractId },
    include: { template: true },
  });
  if (contract.template.wageType === "MONTHLY" && params.effectiveFrom.getUTCDate() !== 1) {
    throw new Error("monthly_wage_requires_month_start");
  }
  return prisma.staffContractWageVersion.create({
    data: {
      staffContractId: params.staffContractId,
      wageAmount: params.wageAmount,
      effectiveFrom: params.effectiveFrom,
      createdByUserId: params.createdByUserId,
    },
  });
}

export async function listStaffContracts(staffUserId: string, companyId: string) {
  return prisma.staffContract.findMany({
    where: { staffUserId, template: { companyId } },
    include: { template: true, wageVersions: true },
    orderBy: { createdAt: "desc" },
  });
}

// 単価は上書きせず、開始日付きのバージョンを積み重ねて履歴として残す
// （編集＝新バージョン追加、終了＝wageType/amountがnullのバージョン追加）。
// この関数はversions配列（effectiveFrom昇順）から、指定日時点で有効な
// バージョンを1つ選ぶ純粋関数 — invoicing.ts / payroll.ts の単価解決で使う。
// weekendOrHolidayを渡すと、土日祝の単価（holidayAmount）が設定されていれば
// そちらを返す（isHolidayRateで土日祝単価を使ったかどうかが分かる）。
// 単価の一番最初の開始日（金額の入っているもの）。勤務日がこれより前なら「単価の開始日より前」
export function firstPricedEffectiveFrom(versions: { wageType: WageType | null; amount: number | null; effectiveFrom: Date }[]) {
  let first: Date | null = null;
  for (const v of versions) {
    if (v.wageType === null || v.amount === null) continue;
    if (!first || v.effectiveFrom < first) first = v.effectiveFrom;
  }
  return first;
}

export function resolveRateVersion<
  T extends { wageType: WageType | null; amount: number | null; holidayAmount?: number | null; effectiveFrom: Date },
>(
  versions: T[],
  asOf: Date,
  opts: { weekendOrHoliday?: boolean } = {},
): { wageType: WageType; amount: number; holidayAmount: number | null; isHolidayRate: boolean } | null {
  let active: T | null = null;
  for (const v of versions) {
    if (v.effectiveFrom <= asOf && (!active || v.effectiveFrom >= active.effectiveFrom)) {
      active = v;
    }
  }
  if (!active || active.wageType === null || active.amount === null) return null;
  const holidayAmount = active.holidayAmount ?? null;
  const isHolidayRate = Boolean(opts.weekendOrHoliday && holidayAmount != null);
  return {
    wageType: active.wageType,
    amount: isHolidayRate ? holidayAmount! : active.amount,
    holidayAmount,
    isHolidayRate,
  };
}

// 賃金単価/請求単価テーブル — keyed by 配属先（自社=null または取引先）＋業務内容。
export async function listPlacementRates(companyId: string) {
  return prisma.companyPlacementRate.findMany({
    where: { companyId },
    include: { companyRelationship: true, versions: { orderBy: { effectiveFrom: "asc" } } },
    orderBy: { createdAt: "asc" },
  });
}

// 依頼主単価/スタッフ単価の「＋業務内容を追加」で、自由入力による表記ゆれ
// （キャディ／キャディ業務／Caddie…）を防ぐための候補一覧。実際にシフトで
// 使われた業務名と、既に登録済みの単価表の業務名を統合して返す。
export async function listKnownTaskNames(companyId: string): Promise<string[]> {
  const [shiftNames, placementNames, staffRateNames] = await Promise.all([
    prisma.shift.findMany({
      where: { companyId, taskName: { not: null } },
      select: { taskName: true },
      distinct: ["taskName"],
    }),
    prisma.companyPlacementRate.findMany({ where: { companyId }, select: { taskName: true }, distinct: ["taskName"] }),
    prisma.staffTaskRate.findMany({ where: { companyId }, select: { taskName: true }, distinct: ["taskName"] }),
  ]);
  const names = new Set<string>();
  for (const s of shiftNames) if (s.taskName) names.add(s.taskName);
  for (const p of placementNames) names.add(p.taskName);
  for (const s of staffRateNames) names.add(s.taskName);
  return Array.from(names).sort((a, b) => a.localeCompare(b, "ja"));
}

// スタッフの業務報告で出す業務内容の候補を勤務先ごとにまとめる（キーはworkplaceTaskKey）。
// 取引先の項目名に合わせるため、単価（CompanyPlacementRate）に登録されている業務内容だけを出す
// （過去のシフトに入っていた別名などは出さない）。社内は社内の単価と、本人の社内の単価の業務内容。
export async function listTaskNamesByWorkplace(companyIds: string[], staffUserId: string): Promise<Record<string, string[]>> {
  if (companyIds.length === 0) return {};
  const [placementRates, ownInhouseRates] = await Promise.all([
    prisma.companyPlacementRate.findMany({
      where: { companyId: { in: companyIds } },
      select: { companyId: true, companyRelationshipId: true, taskName: true },
      orderBy: { createdAt: "asc" },
    }),
    prisma.staffTaskRate.findMany({
      where: { companyId: { in: companyIds }, staffUserId, companyRelationshipId: null },
      select: { companyId: true, companyRelationshipId: true, taskName: true },
      orderBy: { createdAt: "asc" },
    }),
  ]);
  const lists = new Map<string, string[]>();
  for (const r of [...placementRates, ...ownInhouseRates]) {
    const key = workplaceTaskKey(r.companyId, r.companyRelationshipId);
    const list = lists.get(key) ?? [];
    if (!list.includes(r.taskName)) list.push(r.taskName);
    lists.set(key, list);
  }
  return Object.fromEntries(lists);
}

// スタッフが業務報告で選べる勤務先（本人が配属されている依頼主）を会社ごとに。社内はいつでも選べるので含めない
export async function listStaffWorkplacesByCompany(
  staffUserId: string,
  companyIds: string[],
): Promise<Record<string, { companyRelationshipId: string; name: string }[]>> {
  if (companyIds.length === 0) return {};
  const placements = await prisma.staffPlacement.findMany({
    where: {
      staffUserId,
      active: true,
      companyRelationship: { agencyCompanyId: { in: companyIds }, status: "ACTIVE" },
    },
    include: { companyRelationship: { include: { clientCompany: true } } },
  });
  const map: Record<string, { companyRelationshipId: string; name: string }[]> = {};
  for (const p of placements) {
    const companyId = p.companyRelationship.agencyCompanyId!;
    map[companyId] = map[companyId] ?? [];
    map[companyId].push({
      companyRelationshipId: p.companyRelationshipId,
      name: p.companyRelationship.clientCompany?.name ?? p.companyRelationship.proxyName ?? "依頼主",
    });
  }
  return map;
}

// 依頼主が連携済み派遣会社の配属済みスタッフにシフトを作る際の業務内容
// ピッカー用 — 作られるシフトはcompanyIdが派遣会社側になり単価表も
// 派遣会社の非公開情報（オーナー限定）のため、依頼主側からは単価表を
// 見せられない。代わりにこの関係で過去に使われた業務内容名（Shift.
// taskNameの履歴）だけを再利用候補として出す。
export async function listPastTaskNamesForRelationship(companyRelationshipId: string): Promise<string[]> {
  const rows = await prisma.shift.findMany({
    where: { companyRelationshipId, taskName: { not: null } },
    select: { taskName: true },
    distinct: ["taskName"],
  });
  const names = new Set<string>();
  for (const r of rows) if (r.taskName) names.add(r.taskName);
  return Array.from(names).sort((a, b) => a.localeCompare(b, "ja"));
}

// 業務内容名だけを登録する（単価は付けない）— シフト作成時のその場追加用。
// companyRelationshipId がnullの複合ユニークキーはPrismaのupsertでは扱えない
// ため、findFirst+create で代用する。
export async function registerPlacementTaskName(params: {
  companyId: string;
  companyRelationshipId?: string;
  taskName: string;
}) {
  const companyRelationshipId = params.companyRelationshipId || null;
  const existing = await prisma.companyPlacementRate.findFirst({
    where: {
      companyId: params.companyId,
      companyRelationshipId,
      taskName: params.taskName,
    },
  });
  if (existing) return existing;
  return prisma.companyPlacementRate.create({
    data: { companyId: params.companyId, companyRelationshipId, taskName: params.taskName },
  });
}

// 新しい単価バージョンを追加する（既存の単価を上書きしない）。
export async function addPlacementRateVersion(params: {
  companyId: string;
  companyRelationshipId?: string;
  taskName: string;
  wageType: WageType;
  amount: number;
  holidayAmount?: number | null;
  effectiveFrom: Date;
  createdByUserId: string;
}) {
  // 依頼主向けの単価は「請求なし」（0円。研修など）にできる。0円のシフトは請求書に載せない
  const noCharge = Boolean(params.companyRelationshipId) && params.amount === 0;
  if (!noCharge) {
    assertPositiveAmount(params.amount);
    if (params.holidayAmount != null) assertPositiveAmount(params.holidayAmount);
  }
  const rate = await registerPlacementTaskName({
    companyId: params.companyId,
    companyRelationshipId: params.companyRelationshipId,
    taskName: params.taskName,
  });
  return prisma.companyPlacementRateVersion.create({
    data: {
      placementRateId: rate.id,
      wageType: params.wageType,
      amount: params.amount,
      holidayAmount: noCharge ? null : (params.holidayAmount ?? null),
      effectiveFrom: params.effectiveFrom,
      createdByUserId: params.createdByUserId,
    },
  });
}

// 承認済みの実績シフト（出勤した・承認済み）でこの単価が実際に参照されて
// いるかどうか。使用済みの単価は削除できない（過去の給与/請求計算の根拠を
// 壊さないため）。未使用なら、単価をいくつ積んでいても削除してよい
// （「終了する」機能は廃止 — 使わなくなった単価はそのまま放置すればよく、
// 一度も使われていないものだけ間違い登録の取消しとして削除できれば十分）。
export async function isPlacementRateUsed(placementRateId: string): Promise<boolean> {
  const rate = await prisma.companyPlacementRate.findUniqueOrThrow({ where: { id: placementRateId } });
  // 自社(companyRelationshipId=null)向けの登録は請求計算(CLIENTシフトのみ
  // 対象)からは参照されないため、常に未使用扱いでよい。
  if (!rate.companyRelationshipId) return false;
  const shifts = await prisma.shift.findMany({
    where: {
      companyId: rate.companyId,
      companyRelationshipId: rate.companyRelationshipId,
      source: "CLIENT",
      status: { notIn: ["SUPERSEDED", "CANCELLED"] },
    },
    include: { workReport: true },
  });
  return shifts.some((s) => {
    if (!s.workReport || s.workReport.outcome !== "WORKED" || s.workReport.approvalStatus !== "APPROVED") return false;
    const effectiveTaskName = s.workReport.taskName ?? s.taskName;
    return effectiveTaskName === rate.taskName;
  });
}

export async function deletePlacementTaskName(id: string) {
  if (await isPlacementRateUsed(id)) throw new Error("rate_in_use");
  return prisma.companyPlacementRate.delete({ where: { id } });
}

// 給与単価テーブル（スタッフ×業務内容×勤務先）— keyed by staffUserId + taskName
// + companyRelationshipId（null＝社内の勤務）。
export async function listStaffTaskRates(companyId: string) {
  return prisma.staffTaskRate.findMany({
    where: { companyId },
    include: { versions: { orderBy: { effectiveFrom: "asc" } } },
    orderBy: { createdAt: "asc" },
  });
}

// スタッフ本人が自分の単価を閲覧するための、staffUserIdでも絞り込む版
// （編集は引き続き会社側のみ・こちらは参照用）。
export async function listStaffTaskRatesForStaff(companyId: string, staffUserId: string) {
  return prisma.staffTaskRate.findMany({
    where: { companyId, staffUserId },
    include: {
      versions: { orderBy: { effectiveFrom: "asc" } },
      companyRelationship: { include: { clientCompany: true } },
    },
    orderBy: { createdAt: "asc" },
  });
}

// シフトの勤務先(companyRelationshipId)に一致する行だけを使う（null＝社内の勤務）。
// 以前あった「勤務先問わず（null）の行を依頼主の現場の代わりに使う」仕組みはやめた —
// 依頼主の現場の単価は、その依頼主で入れた単価か、無ければ基本給のどちらかだけ。
export function pickStaffTaskRate<T extends { companyRelationshipId: string | null }>(
  rows: T[],
  shiftCompanyRelationshipId: string | null,
): T | null {
  return rows.find((r) => r.companyRelationshipId === shiftCompanyRelationshipId) ?? null;
}

// あるスタッフの有効な雇用契約（ACTIVE）の業務内容（jobDescription）と
// 一致するかどうか。一致する場合、その業務内容は既に契約の基本給で完全に
// カバーされている（StaffDetailPanelの「基本給」行がまさにこれ）。
export async function isCoveredByBaseContract(params: { companyId: string; staffUserId: string; taskName: string }) {
  const contract = await prisma.staffContract.findFirst({
    where: {
      staffUserId: params.staffUserId,
      status: "ACTIVE",
      template: { companyId: params.companyId, jobDescription: params.taskName },
    },
  });
  return Boolean(contract);
}

// 業務内容名だけを登録する（単価は付けない）— 業務報告での新規追加など、
// その場登録用。companyRelationshipId がnullの複合ユニークキーはPrismaの
// upsertでは扱えないため、findFirst+create で代用する
// （registerPlacementTaskNameと同じ理由）。
export async function registerStaffTaskName(params: {
  companyId: string;
  staffUserId: string;
  taskName: string;
  companyRelationshipId?: string;
}) {
  const existing = await prisma.staffTaskRate.findFirst({
    where: {
      companyId: params.companyId,
      staffUserId: params.staffUserId,
      taskName: params.taskName,
      companyRelationshipId: params.companyRelationshipId ?? null,
    },
  });
  if (existing) return existing;
  return prisma.staffTaskRate.create({
    data: {
      companyId: params.companyId,
      staffUserId: params.staffUserId,
      taskName: params.taskName,
      companyRelationshipId: params.companyRelationshipId,
    },
  });
}

export async function addStaffTaskRateVersion(params: {
  companyId: string;
  staffUserId: string;
  taskName: string;
  companyRelationshipId?: string;
  wageType: WageType;
  amount: number;
  holidayAmount?: number | null;
  effectiveFrom: Date;
  createdByUserId: string;
}) {
  assertPositiveAmount(params.amount);
  if (params.holidayAmount != null) assertPositiveAmount(params.holidayAmount);
  const rate = await registerStaffTaskName({
    companyId: params.companyId,
    staffUserId: params.staffUserId,
    taskName: params.taskName,
    companyRelationshipId: params.companyRelationshipId,
  });
  // 単価を入れたら「基本給と同じ」はやめる（入れた単価で計算する）
  if (rate.followsBaseWage) await prisma.staffTaskRate.update({ where: { id: rate.id }, data: { followsBaseWage: false } });
  return prisma.staffTaskRateVersion.create({
    data: {
      staffTaskRateId: rate.id,
      wageType: params.wageType,
      amount: params.amount,
      holidayAmount: params.holidayAmount ?? null,
      effectiveFrom: params.effectiveFrom,
      createdByUserId: params.createdByUserId,
    },
  });
}

// 個別単価を「この日で終了」にする（wageType/amountがnullのバージョンを積む）。
// その日以降は契約書の基本給で計算され、それより前の分は今までの単価のまま。
// 使用済みで削除できない単価も、これで使わないようにできる（再契約のときなど）。
export async function endStaffTaskRate(params: { staffTaskRateId: string; effectiveFrom: Date; createdByUserId: string }) {
  return prisma.staffTaskRateVersion.create({
    data: {
      staffTaskRateId: params.staffTaskRateId,
      wageType: null,
      amount: null,
      holidayAmount: null,
      effectiveFrom: params.effectiveFrom,
      createdByUserId: params.createdByUserId,
    },
  });
}

// その日時点で、個別単価が「終了」になっているか（終了のバージョンが有効か）
export function isRateEndedAt<T extends { wageType: WageType | null; effectiveFrom: Date }>(versions: T[], asOf: Date) {
  let active: T | null = null;
  for (const v of versions) {
    if (v.effectiveFrom <= asOf && (!active || v.effectiveFrom >= active.effectiveFrom)) active = v;
  }
  return Boolean(active && active.wageType === null);
}

// 承認済みの実績シフト（出勤した・承認済み）でこの単価が実際に参照されて
// いるか（pickStaffTaskRateの解決結果がこの行と一致するか）を判定する。
// 使用済みなら削除不可、未使用ならいつでも削除できる（「終了する」機能は
// 廃止 — 使わなくなった単価はそのまま放置すればよい）。
export async function isStaffTaskRateUsed(staffTaskRateId: string): Promise<boolean> {
  const rate = await prisma.staffTaskRate.findUniqueOrThrow({ where: { id: staffTaskRateId } });
  const siblings = await prisma.staffTaskRate.findMany({
    where: { companyId: rate.companyId, staffUserId: rate.staffUserId, taskName: rate.taskName },
  });
  const shifts = await prisma.shift.findMany({
    where: {
      companyId: rate.companyId,
      staffUserId: rate.staffUserId,
      status: { notIn: ["SUPERSEDED", "CANCELLED"] },
    },
    include: { workReport: true },
  });
  return shifts.some((s) => {
    if (!s.workReport || s.workReport.outcome !== "WORKED" || s.workReport.approvalStatus !== "APPROVED") return false;
    const effectiveTaskName = s.workReport.taskName ?? s.taskName;
    if (effectiveTaskName !== rate.taskName) return false;
    return pickStaffTaskRate(siblings, s.companyRelationshipId)?.id === rate.id;
  });
}

export async function deleteStaffTaskRate(id: string) {
  // 単価が一度も入っていない行（シフトから自動で作られた名前だけの行）は計算に使われていないので、いつでも消せる
  const priced = await prisma.staffTaskRateVersion.count({ where: { staffTaskRateId: id, wageType: { not: null }, amount: { not: null } } });
  if (priced > 0 && (await isStaffTaskRateUsed(id))) throw new Error("rate_in_use");
  return prisma.staffTaskRate.delete({ where: { id } });
}

// スタッフの単価の履歴を1件消す（間違えて入れた単価など）。消すとその期間は、ほかの履歴（無ければ基本給）で計算し直される。
// 最後の1件は消せない（単価ごと消す「削除する」を使う。使用済みの単価を黙って基本給に戻さないため）
export async function deleteStaffTaskRateVersion(staffTaskRateId: string, versionId: string) {
  const versions = await prisma.staffTaskRateVersion.findMany({ where: { staffTaskRateId } });
  if (!versions.some((v) => v.id === versionId)) throw new Error("not_found");
  const remaining = versions.filter((v) => v.id !== versionId);
  if (!remaining.some((v) => v.wageType !== null && v.amount !== null)) throw new Error("last_version");
  await prisma.staffTaskRateVersion.delete({ where: { id: versionId } });
}

// スタッフの単価の履歴の開始日を直す（同じ日に始まる履歴が他にある時は直せない）
export async function moveStaffTaskRateVersion(staffTaskRateId: string, versionId: string, effectiveFrom: Date) {
  const versions = await prisma.staffTaskRateVersion.findMany({ where: { staffTaskRateId } });
  if (!versions.some((v) => v.id === versionId)) throw new Error("not_found");
  if (versions.some((v) => v.id !== versionId && v.effectiveFrom.getTime() === effectiveFrom.getTime())) {
    throw new Error("same_date");
  }
  await prisma.staffTaskRateVersion.update({ where: { id: versionId }, data: { effectiveFrom } });
}
