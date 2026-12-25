import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
import { fillPersonName } from "./_lib/personName.mjs";

// 会社からスタッフへのお知らせ：
// ・宛先は「全スタッフ（自社＋派遣）／自社スタッフのみ／チームを選ぶ／個別に選ぶ」
// ・スタッフは「お知らせ」メニューに溜まり（会社名・タイトル・掲載日、未読は太字・数字のバッジ）、
//   ホームの上には未読が最大3件＋「すべて見る」。開くと既読、すべて既読にもできる
// ・会社側で直すとスタッフのお知らせにも反映（編集済み）、削除するとスタッフからも消える
// ・添付ファイルは受け取ったスタッフと会社の人だけが開ける

function log(label, ok) {
  console.log(`${ok ? "OK  " : "FAIL"} ${label}`);
  if (!ok) process.exitCode = 1;
}
function psql(sql) {
  return execSync(`PGPASSWORD=postgres psql -h localhost -U postgres -d teera -t -A -c "${sql.replace(/"/g, '\\"')}"`)
    .toString()
    .split("\n")
    .filter((line) => !/^(INSERT|UPDATE|DELETE)\s/.test(line))
    .join("\n")
    .trim();
}

// ブラウザからVercel Blobへのアップロードを差し替える（smoke-note-attachmentsと同じ）
async function mockBlobUpload(page) {
  let n = 0;
  await page.route("**/api/note-attachments/upload", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        type: "blob.generate-client-token",
        clientToken: `vercel_blob_client_teststore_${Buffer.from(JSON.stringify({ validUntil: Date.now() + 60000 })).toString("base64")}`,
      }),
    }),
  );
  await page.route(/vercel\.com\/api\/blob|blob\.vercel-storage\.com/, (route) => {
    n += 1;
    const pathname = `note-attachments/file-${Date.now()}-${n}`;
    return route.fulfill({
      contentType: "application/json",
      headers: { "access-control-allow-origin": "*" },
      body: JSON.stringify({
        url: `https://teststore.public.blob.vercel-storage.com/${pathname}`,
        downloadUrl: `https://teststore.public.blob.vercel-storage.com/${pathname}?download=1`,
        pathname,
        contentType: "application/octet-stream",
        contentDisposition: "inline",
      }),
    });
  });
}

const browser = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium" });
const admin = await (await browser.newContext()).newPage();
const staff = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
const suffix = Date.now();
const companyName = `お知らせ確認株式会社${suffix}`;
const staffEmail = `announce-staff-${suffix}@example.com`;

try {
  await admin.goto("http://localhost:3000/register");
  await fillPersonName(admin, "お知らせ本部");
  await admin.fill("#email", `announce-admin-${suffix}@example.com`);
  await admin.click("button[type=submit]");
  await admin.waitForTimeout(400);
  await admin.goto(extractMagicLinkFromLog());
  await admin.waitForURL("http://localhost:3000/register/company");
  await admin.fill("#name", companyName);
  await admin.click("button[type=submit]");
  await admin.waitForURL("http://localhost:3000/company");
  const companyId = psql(`select id from "Company" where name='${companyName}';`);

  // 本物のスタッフ（ホームで確認する人）
  await admin.goto("http://localhost:3000/company/roster");
  await admin.click("text=＋スタッフを追加");
  await admin.click("text=本アカウントを招待");
  await admin.getByRole("button", { name: "招待URLを発行する" }).click();
  await admin.waitForSelector("input[readonly]");
  const inviteUrl = await admin.locator("input[readonly]").inputValue();
  await staff.goto(inviteUrl);
  await staff.click("text=アカウントを作成して参加する");
  await fillPersonName(staff, "お知らせスタッフ");
  await staff.fill("#email", staffEmail);
  await staff.click("button[type=submit]");
  await staff.waitForTimeout(400);
  await staff.goto(extractMagicLinkFromLog());
  await staff.waitForURL(new RegExp("/invite/"));
  await staff.click("text=参加する");
  await staff.waitForURL(/\/staff/);
  const realStaffId = psql(`select id from "User" where email='${staffEmail}';`);

  // チームA（本物のスタッフが所属）、チームに入っていない自社スタッフ、派遣スタッフ
  const teamA = psql(
    `with ins as (insert into "Team" (id, "companyId", name) values (gen_random_uuid()::text, '${companyId}', 'チームA') returning id) select id from ins;`,
  );
  psql(`insert into "TeamMembership" (id, "teamId", "userId", role) values (gen_random_uuid()::text, '${teamA}', '${realStaffId}', 'TEAM_MEMBER');`);
  const user = (name) =>
    psql(
      `with ins as (insert into "User" (id, email, name, "createdAt", "updatedAt") values (gen_random_uuid()::text, 'ann-${suffix}-' || floor(random()*1e9)::text || '@example.com', '${name}', now(), now()) returning id) select id from ins;`,
    );
  const otherStaff = user("チーム外スタッフ");
  psql(`insert into "CompanyMembership" (id, "userId", "companyId", role) values (gen_random_uuid()::text, '${otherStaff}', '${companyId}', 'STAFF');`);
  const agencyCompany = psql(
    `with ins as (insert into "Company" (id, name, "createdAt", "updatedAt") values (gen_random_uuid()::text, '派遣元${suffix}', now(), now()) returning id) select id from ins;`,
  );
  const rel = psql(
    `with ins as (insert into "CompanyRelationship" (id, "ownerCompanyId", "agencyCompanyId", "clientCompanyId", status, "createdAt") values (gen_random_uuid()::text, '${agencyCompany}', '${agencyCompany}', '${companyId}', 'ACTIVE', now()) returning id) select id from ins;`,
  );
  const agencyStaff = user("派遣スタッフ");
  psql(`insert into "StaffPlacement" (id, "staffUserId", "companyRelationshipId", active) values (gen_random_uuid()::text, '${agencyStaff}', '${rel}', true);`);

  const noticeFor = (uid, title) =>
    psql(`select count(*) from "StaffNotice" n join "CompanyAnnouncement" a on a.id=n."companyAnnouncementId" where n."staffUserId"='${uid}' and a.title='${title}';`);

  const post = async ({ title, body, audience, teams = [], people = [] }) => {
    await admin.goto("http://localhost:3000/company");
    await admin.getByRole("button", { name: "お知らせ", exact: true }).click();
  await admin.getByRole("button", { name: "お知らせ", exact: true }).click();
    await admin.getByRole("button", { name: "＋お知らせを作成" }).click();
    await admin.getByLabel("件名（必須）").fill(title);
    if (body) await admin.getByLabel("本文").fill(body);
    if (audience) await admin.getByLabel("宛先").selectOption({ label: audience });
    for (const t of teams) await admin.getByRole("group", { name: "チーム" }).getByLabel(t).check();
    for (const p of people) {
      await admin.getByPlaceholder("名前で探す").fill(p);
      await admin.getByRole("group", { name: "スタッフ" }).getByLabel(p).check();
    }
    await admin.getByRole("button", { name: "お知らせを出す", exact: true }).click();
    await admin.getByText(/人にお知らせしました/).waitFor({ timeout: 15000 });
  };

  // ダッシュボードの「よく使う操作」から開ける
  await admin.goto("http://localhost:3000/company?announce=1#announcements");
  // ポップアップは画面の読み込みが終わってから開くので、開くのを待ってから数える
  await admin.getByRole("dialog", { name: "お知らせを作成" }).getByLabel("件名（必須）").waitFor({ timeout: 10000 }).catch(() => {});
  log(
    "「お知らせを作成」で作成のポップアップが開いた状態になる",
    (await admin.getByRole("dialog", { name: "お知らせを作成" }).getByLabel("件名（必須）").count()) === 1,
  );
  log("お知らせのタブに説明文は出さない", !(await admin.locator("#announcements").innerText()).includes("スタッフに出したお知らせです"));
  await admin.getByRole("dialog", { name: "お知らせを作成" }).getByRole("button", { name: "閉じる" }).click();
  const tabLabels = await admin
    .locator("[data-dashboard-tabs]")
    .getByRole("button")
    .allInnerTexts();
  log("お知らせはダッシュボードのタブ（やること・お知らせ・管理メモ・販促品）の2番目に並ぶ", tabLabels.join(",") === "やること,お知らせ,管理メモ,販促品", tabLabels.join(","));
  await admin.getByRole("button", { name: "販促品", exact: true }).click();
  await admin.getByRole("button", { name: "＋販促品を登録" }).click();
  log("販促品のタブから販促品の登録画面が開く", await admin.getByRole("button", { name: /画像を添付（5枚/ }).isVisible());

  await post({ title: "全員へのお知らせ", body: "年末年始は12/29〜1/3お休みです" });
  log(
    "全スタッフ宛ては自社スタッフと派遣スタッフに届く",
    noticeFor(realStaffId, "全員へのお知らせ") === "1" && noticeFor(otherStaff, "全員へのお知らせ") === "1" && noticeFor(agencyStaff, "全員へのお知らせ") === "1",
  );
  await post({ title: "自社だけ", audience: "自社スタッフのみ" });
  log(
    "自社スタッフのみは派遣スタッフに届かない",
    noticeFor(realStaffId, "自社だけ") === "1" && noticeFor(otherStaff, "自社だけ") === "1" && noticeFor(agencyStaff, "自社だけ") === "0",
  );
  await post({ title: "チームAだけ", audience: "チームを選ぶ", teams: ["チームA"] });
  log(
    "チーム宛てはそのチームのスタッフだけ",
    noticeFor(realStaffId, "チームAだけ") === "1" && noticeFor(otherStaff, "チームAだけ") === "0" && noticeFor(agencyStaff, "チームAだけ") === "0",
  );
  await post({ title: "個別のお知らせ", audience: "個別に選ぶ", people: ["お知らせスタッフ", "派遣スタッフ"] });
  log(
    "個別は選んだ人だけ（派遣スタッフも選べる）",
    noticeFor(realStaffId, "個別のお知らせ") === "1" && noticeFor(otherStaff, "個別のお知らせ") === "0" && noticeFor(agencyStaff, "個別のお知らせ") === "1",
  );
  await admin.locator("#announcements").getByText("個別（2人）").waitFor({ timeout: 15000 }).catch(() => {});
  let card = await admin.locator("#announcements").innerText();
  log("会社側の一覧に宛先が出る", card.includes("チームA") && card.includes("個別（2人）") && card.includes("自社スタッフのみ"));
  // 個別のお知らせは、開くと誰に送ったかが分かる
  await admin.locator("#announcements li", { hasText: "個別のお知らせ" }).getByRole("button", { name: /個別のお知らせ/ }).first().click();
  const recipients = admin.locator("#announcements").getByTestId("announcement-recipients");
  await recipients.waitFor({ timeout: 10000 }).catch(() => {});
  const recipientsText = (await recipients.textContent().catch(() => "")) ?? "";
  log("個別のお知らせを開くと送った人の名前が出る", recipientsText.includes("お知らせスタッフ") && recipientsText.includes("派遣スタッフ"));
  log("既読の人数は出さない", !card.includes("既読"));

  // 添付（DBに直接付ける）— 受け取った人は開ける、受け取っていない人は開けない
  const annId = psql(`select id from "CompanyAnnouncement" where "companyId"='${companyId}' and title='全員へのお知らせ';`);
  const attId = psql(
    `insert into "NoteAttachment" (id, "companyAnnouncementId", url, "fileName", "contentType", size, "createdAt") values (gen_random_uuid()::text, '${annId}', 'http://localhost:3000/does-not-exist.png', '案内.png', 'image/png', 100, now()) returning id;`,
  );
  const teamOnlyId = psql(`select id from "CompanyAnnouncement" where "companyId"='${companyId}' and title='チームAだけ';`);
  const att2Id = psql(
    `insert into "NoteAttachment" (id, "companyAnnouncementId", url, "fileName", "contentType", size, "createdAt") values (gen_random_uuid()::text, '${teamOnlyId}', 'http://localhost:3000/does-not-exist.png', '別紙.png', 'image/png', 100, now()) returning id;`,
  );
  // 「チームAだけ」を本物のスタッフが受け取っていないことにして、開けないのを確かめる
  // （チームAからも外す。チームにいるままだと、あとから入った人向けに過去のお知らせとして足される）
  psql(`delete from "TeamMembership" where "teamId"='${teamA}' and "userId"='${realStaffId}';`);
  psql(`delete from "StaffNotice" where "companyAnnouncementId"='${teamOnlyId}' and "staffUserId"='${realStaffId}';`);
  const s1 = (await staff.request.get(`http://localhost:3000/api/note-attachments/${attId}`)).status();
  const s2 = (await staff.request.get(`http://localhost:3000/api/note-attachments/${att2Id}`)).status();
  log("受け取ったお知らせの添付は開ける（403にならない）", s1 !== 403);
  log("受け取っていないお知らせの添付は開けない（403）", s2 === 403);
  log("会社の管理者は添付を開ける", (await admin.request.get(`http://localhost:3000/api/note-attachments/${att2Id}`)).status() !== 403);

  // スタッフのホーム：未読が最大3件＋すべて見る
  await staff.goto("http://localhost:3000/staff");
  await staff.waitForTimeout(1200);
  const popupClose = staff.getByRole("button", { name: "✕", exact: true });
  if ((await popupClose.count()) > 0) await popupClose.first().click();
  let home = await staff.locator("main").innerText();
  log("ホームに「お知らせ（未読3件）」が出る", home.includes("お知らせ（未読3件）"));
  log("ホームには最大3件（新しい順）", home.includes("個別のお知らせ") && home.includes("自社だけ") && home.includes("全員へのお知らせ"));
  const navBadge = await staff.getByRole("link", { name: /お知らせ/ }).filter({ hasText: "3" }).count();
  log("メニューの「お知らせ」に未読数が出る", navBadge > 0);

  // お知らせの一覧
  await staff.getByRole("link", { name: "すべて見る" }).click();
  await staff.waitForURL(/\/staff\/notices/);
  await staff.waitForTimeout(500);
  let list = await staff.locator("main").innerText();
  log("一覧に会社名・タイトルが出る", list.includes(companyName) && list.includes("全員へのお知らせ"));
  const boldCount = await staff.locator("main li span.font-bold").count();
  log("未読は太字（3件）", boldCount === 3);
  await staff.locator("main li button", { hasText: "全員へのお知らせ" }).click();
  await staff.waitForTimeout(800);
  list = await staff.locator("main").innerText();
  log(
    "開くと本文と添付が出る",
    list.includes("年末年始は12/29〜1/3お休みです") && (await staff.getByRole("button", { name: "案内.pngを大きく表示" }).count()) === 1,
  );
  log("開くと既読になる", psql(`select count(*) from "StaffNotice" where "staffUserId"='${realStaffId}' and "readAt" is null;`) === "2");

  // 会社側で直す → スタッフにも反映（編集済み）。仮の添付（保存先が本物でない）は外しておく
  psql(`delete from "NoteAttachment" where id in ('${attId}', '${att2Id}');`);
  await admin.goto("http://localhost:3000/company");
  await admin.getByRole("button", { name: "お知らせ", exact: true }).click();
  await admin.locator("#announcements li", { hasText: "全員へのお知らせ" }).getByRole("button", { name: /を編集$/ }).click();
  await admin.getByLabel("本文").fill("年末年始は12/28〜1/4お休みです");
  await admin.getByRole("button", { name: "保存する" }).click();
  await admin.waitForTimeout(1200);
  card = await admin.locator("#announcements").innerText();
  log("一覧は本文を出さず、タイトル・日付・宛先だけ（編集済み）", card.includes("（編集済み）") && !card.includes("12/28〜1/4"));
  await admin.locator("#announcements li button", { hasText: "全員へのお知らせ" }).first().click();
  log("押すと本文が開く", (await admin.locator("#announcements").innerText()).includes("12/28〜1/4"));
  await staff.goto("http://localhost:3000/staff/notices");
  await staff.locator("main li button", { hasText: "全員へのお知らせ" }).click();
  await staff.waitForTimeout(500);
  list = await staff.locator("main").innerText();
  log("直した内容がスタッフにも反映される", list.includes("12/28〜1/4") && list.includes("（編集済み）"));
  log("直しても既読はそのまま", psql(`select count(*) from "StaffNotice" where "staffUserId"='${realStaffId}' and "readAt" is null;`) === "2");

  // すべて既読
  await staff.getByRole("button", { name: "すべて既読にする" }).click();
  await staff.waitForTimeout(800);
  log("すべて既読にできる", psql(`select count(*) from "StaffNotice" where "staffUserId"='${realStaffId}' and "readAt" is null;`) === "0");
  await staff.goto("http://localhost:3000/staff");
  await staff.waitForTimeout(800);
  home = await staff.locator("main").innerText();
  log("未読が無いとホームのお知らせ欄は出ない", !home.includes("お知らせ（未読"));

  // スタッフ詳細の「社内メモ」タブ：メモと本人に送ったお知らせを1つの一覧に新しい順で並べ、タグで分ける。お知らせはそこから送れる
  await admin.setViewportSize({ width: 390, height: 844 });
  await admin.goto(`http://localhost:3000/company/roster?staff=${realStaffId}`);
  await admin.getByRole("button", { name: "社内メモ" }).click();
  const noticeCards = admin.getByTestId("sent-notice");
  await noticeCards.first().waitFor({ timeout: 15000 });
  let cardsText = await noticeCards.allInnerTexts();
  log(
    "スタッフ詳細に、個別に送ったお知らせが「お知らせ」のタグと既読付きで出る（全員・チームあては出ない）",
    cardsText.length === 1 && cardsText[0].includes("個別のお知らせ") && cardsText[0].includes("お知らせ") && cardsText[0].includes("既読"),
  );
  // メモを1件書く（「社内メモ」のタグが付く）
  await admin.getByRole("button", { name: "＋メモ作成" }).click();
  await admin.getByPlaceholder("このスタッフに関するメモを入力").fill("面談したい");
  await admin.getByRole("button", { name: "作成", exact: true }).click();
  await admin.getByTestId("note-single").first().waitFor({ timeout: 15000 });
  log("メモには「社内メモ」のタグが付く", (await admin.getByTestId("note-single").first().innerText()).includes("社内メモ"));
  // お知らせを画像付きで送る
  await mockBlobUpload(admin);
  await admin.getByRole("button", { name: "＋お知らせを送る" }).click();
  await admin.getByTestId("sent-notice-title").fill("面談の日程");
  await admin.getByTestId("sent-notice-body").fill("来週どこかで15分ください");
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  );
  await admin.locator('input[type=file]').last().setInputFiles({ name: "地図.png", mimeType: "image/png", buffer: png });
  await admin.waitForTimeout(2500);
  await admin.screenshot({ path: process.env.SHOT_DIR ? `${process.env.SHOT_DIR}/sent-notice-form.png` : "/tmp/sent-notice-form.png" });
  await admin.getByRole("button", { name: "送る", exact: true }).click();
  await noticeCards.filter({ hasText: "面談の日程" }).waitFor({ timeout: 15000 });
  cardsText = await noticeCards.allInnerTexts();
  log(
    "スタッフ詳細から送ると、その人だけに届いて一覧に未読で出る",
    noticeFor(realStaffId, "面談の日程") === "1" && noticeFor(otherStaff, "面談の日程") === "0" && cardsText.some((t) => t.includes("面談の日程") && t.includes("未読")),
  );
  log(
    "送った直後のお知らせは開いて出て、前からあるお知らせは閉じている",
    (await noticeCards.filter({ hasText: "面談の日程" }).getByTestId("sent-notice-detail").count()) === 1 &&
      (await noticeCards.filter({ hasText: "個別のお知らせ" }).getByTestId("sent-notice-detail").count()) === 0,
  );
  await noticeCards.filter({ hasText: "面談の日程" }).getByRole("button", { name: "面談の日程" }).first().click();
  log("お知らせは押すと畳める", (await noticeCards.filter({ hasText: "面談の日程" }).getByTestId("sent-notice-detail").count()) === 0);
  const attachCount = psql(
    `select count(*) from "NoteAttachment" a join "CompanyAnnouncement" c on c.id=a."companyAnnouncementId" where c."companyId"='${companyId}' and c.title='面談の日程';`,
  );
  log("お知らせに画像を付けて送れる", attachCount === "1");
  const order = await admin.locator("[data-testid=sent-notice], [data-testid=note-single]").allInnerTexts();
  log("メモとお知らせが1つの一覧に新しい順で並ぶ", order.length === 3 && order[0].includes("面談の日程") && order[1].includes("面談したい") && order[2].includes("個別のお知らせ"));
  await noticeCards.filter({ hasText: "面談の日程" }).getByRole("button", { name: "面談の日程" }).first().click();
  await admin.waitForTimeout(300);
  await admin.screenshot({ path: process.env.SHOT_DIR ? `${process.env.SHOT_DIR}/sent-notices.png` : "/tmp/sent-notices.png" });
  await staff.goto("http://localhost:3000/staff/notices");
  await staff.waitForTimeout(500);
  log("スタッフのお知らせに届く", (await staff.locator("main").innerText()).includes("面談の日程"));
  // スタッフ詳細から直す・削除する（ダッシュボードで直す・削除するのと同じ）
  const mendan = noticeCards.filter({ hasText: "面談の日程" });
  await mendan.getByRole("button", { name: "「面談の日程」を編集" }).click();
  await admin.waitForTimeout(300);
  await admin.screenshot({ path: process.env.SHOT_DIR ? `${process.env.SHOT_DIR}/sent-notice-edit.png` : "/tmp/sent-notice-edit.png" });
  await admin.getByTestId("sent-notice-title").fill("面談の日程（変更）");
  await admin.getByRole("button", { name: "保存する", exact: true }).click();
  await noticeCards.filter({ hasText: "面談の日程（変更）" }).waitFor({ timeout: 15000 });
  log(
    "スタッフ詳細から直すと、お知らせが直り「編集済み」と出る",
    noticeFor(realStaffId, "面談の日程（変更）") === "1" && (await noticeCards.filter({ hasText: "面談の日程（変更）" }).innerText()).includes("（編集済み）"),
  );
  await noticeCards.filter({ hasText: "面談の日程（変更）" }).getByRole("button", { name: "「面談の日程（変更）」を編集" }).click();
  await admin.getByRole("button", { name: "このお知らせを削除する" }).click();
  await admin.getByRole("button", { name: "削除する", exact: true }).click();
  await noticeCards.filter({ hasText: "面談の日程（変更）" }).waitFor({ state: "detached", timeout: 15000 });
  log("スタッフ詳細から削除すると、本人のお知らせからも消える", noticeFor(realStaffId, "面談の日程（変更）") === "0");
  await admin.setViewportSize({ width: 1280, height: 720 });
  await admin.goto("http://localhost:3000/company");
  await admin.getByRole("button", { name: "お知らせ", exact: true }).click();

  // 削除
  // 削除は鉛筆（編集）のポップアップの中から
  log("一覧に削除ボタンは出さない", (await admin.locator("#announcements li").getByRole("button", { name: "削除", exact: true }).count()) === 0);
  await admin.locator("#announcements li", { hasText: "個別のお知らせ" }).getByRole("button", { name: /を編集$/ }).click();
  admin.once("dialog", (d) => d.accept());
  await admin.getByRole("dialog", { name: "お知らせを編集" }).getByRole("button", { name: "このお知らせを削除する" }).click();
  await admin.waitForTimeout(1000);
  log("削除するとスタッフのお知らせも消える", noticeFor(realStaffId, "個別のお知らせ") === "0" && noticeFor(agencyStaff, "個別のお知らせ") === "0");
  await staff.goto("http://localhost:3000/staff/notices");
  await staff.waitForTimeout(500);
  list = await staff.locator("main").innerText();
  log("削除したお知らせは一覧に出ない", !list.includes("個別のお知らせ") && list.includes("全員へのお知らせ"));

  console.log(process.exitCode ? "COMPANY ANNOUNCEMENTS SMOKE TEST HAD FAILURES" : "COMPANY ANNOUNCEMENTS SMOKE TEST PASSED");
} catch (err) {
  console.error("COMPANY ANNOUNCEMENTS SMOKE TEST FAILED", err);
  process.exitCode = 1;
} finally {
  await browser.close();
}
