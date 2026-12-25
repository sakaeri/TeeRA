import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import Stripe from "stripe";
import { extractMagicLinkFromLog } from "./_lib/magicLinkAuth.mjs";
import { fillPersonName } from "./_lib/personName.mjs";

function log(label, ok) {
  console.log(`${ok ? "OK  " : "FAIL"} ${label}`);
  if (!ok) process.exitCode = 1;
}
function psql(sql) {
  return execSync(
    `PGPASSWORD=postgres psql -h localhost -U postgres -d teera -t -A -c "${sql.replace(/"/g, '\\"')}"`,
  )
    .toString()
    .trim();
}

// 課金プラン（Stripeサブスク）の検証:
// - checkout.session.completed(mode:subscription)でCompany.planTierが
//   更新され、StripeSubscriptionがACTIVEになる
// - customer.subscription.deletedで無料プランに戻る（グランドファザリング
//   なし、その場で即座に反映）
// - 既存の一回払い（Tee購入）のwebhookフロー（mode:payment）が
//   session.mode分岐追加後も壊れていないことの回帰確認

const browser = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium" });
const ctx = await browser.newContext();
const page = await ctx.newPage();
const email = `subcheckout-admin-${Date.now()}@example.com`;
const companyName = `サブスク確認株式会社${Date.now()}`;

try {
  await page.goto("http://localhost:3000/register");
  await fillPersonName(page, "サブスク確認管理者");
  await page.fill("#email", email);
  await page.click("button[type=submit]");
  await page.waitForTimeout(400);
  await page.goto(extractMagicLinkFromLog());
  await page.waitForURL("http://localhost:3000/register/company");
  await page.fill("#name", companyName);
  await page.click("button[type=submit]");
  await page.waitForURL("http://localhost:3000/company");

  const companyId = psql(`select id from "Company" where name='${companyName}' order by "createdAt" desc limit 1;`);
  let planTier = psql(`select "planTier" from "Company" where id='${companyId}';`);
  log("会社登録直後は無料プラン", planTier === "FREE");

  // プランの選択・変更はTee残高ページの「プランを選ぶ」ポップアップに集約されている
  await page.goto("http://localhost:3000/company/wallet");
  let bodyText = await page.textContent("body");
  log("Tee残高ページに現在のプラン（無料）が表示される", bodyText.includes("現在のプラン") && bodyText.includes("無料プラン"));
  await page.getByRole("button", { name: "プランを選ぶ" }).click();
  bodyText = await page.textContent("body");
  log(
    "Tee残高ページのプランポップアップにスタンダード/ビジネス/プロ/エンタープライズへのアップグレードボタンが表示される",
    (bodyText.match(/このプランにする/g) ?? []).length === 4,
  );
  await page.click("text=✕");

  // --- Stripeサブスクcheckout + webhook simulation (local HMAC, no network needed) ---
  const stripe = new Stripe("sk_test_local_dev_placeholder_not_a_real_key");
  const sessionId = `cs_test_sub_${Date.now()}`;
  const stripeSubId = `sub_test_${Date.now()}`;

  psql(
    `insert into "StripeSubscription" (id, "companyId", "stripeCheckoutSessionId", "planTier", status, "createdAt", "updatedAt") ` +
      `values (gen_random_uuid()::text, '${companyId}', '${sessionId}', 'STANDARD', 'PENDING', now(), now());`,
  );

  const payload = JSON.stringify({
    id: `evt_test_${Date.now()}`,
    object: "event",
    type: "checkout.session.completed",
    data: {
      object: {
        id: sessionId,
        mode: "subscription",
        payment_status: "paid",
        subscription: stripeSubId,
        object: "checkout.session",
      },
    },
  });
  const header = stripe.webhooks.generateTestHeaderString({
    payload,
    secret: "whsec_local_dev_placeholder_not_real",
  });

  const resp = await fetch("http://localhost:3000/api/webhooks/stripe", {
    method: "POST",
    headers: { "content-type": "application/json", "stripe-signature": header },
    body: payload,
  });
  log("サブスクcheckout完了イベントをwebhookが受理する", resp.status === 200);

  planTier = psql(`select "planTier" from "Company" where id='${companyId}';`);
  log("Company.planTierがSTANDARDになる", planTier === "STANDARD");
  const subStatus = psql(`select status, "stripeSubscriptionId" from "StripeSubscription" where "stripeCheckoutSessionId"='${sessionId}';`);
  log("StripeSubscriptionがACTIVEになり、stripeSubscriptionIdが記録される", subStatus === `ACTIVE|${stripeSubId}`);

  // idempotency: replay the same event should not error or double-apply
  const resp2 = await fetch("http://localhost:3000/api/webhooks/stripe", {
    method: "POST",
    headers: { "content-type": "application/json", "stripe-signature": header },
    body: payload,
  });
  log("webhookの再送も受理される（冪等）", resp2.status === 200);
  planTier = psql(`select "planTier" from "Company" where id='${companyId}';`);
  log("再送してもplanTierはSTANDARDのまま", planTier === "STANDARD");

  await page.goto("http://localhost:3000/company/wallet");
  bodyText = await page.textContent("body");
  log("Tee残高ページの残高カードのプラン表示がスタンダードに更新される", bodyText.includes("スタンダードプラン"));

  // --- 解約イベントで無料プランに即座に戻る（グランドファザリングなし） ---
  const cancelPayload = JSON.stringify({
    id: `evt_test_cancel_${Date.now()}`,
    object: "event",
    type: "customer.subscription.deleted",
    data: { object: { id: stripeSubId, status: "canceled", object: "subscription" } },
  });
  const cancelHeader = stripe.webhooks.generateTestHeaderString({
    payload: cancelPayload,
    secret: "whsec_local_dev_placeholder_not_real",
  });
  const cancelResp = await fetch("http://localhost:3000/api/webhooks/stripe", {
    method: "POST",
    headers: { "content-type": "application/json", "stripe-signature": cancelHeader },
    body: cancelPayload,
  });
  log("解約イベントをwebhookが受理する", cancelResp.status === 200);

  planTier = psql(`select "planTier" from "Company" where id='${companyId}';`);
  log("解約で即座に無料プランへ戻る", planTier === "FREE");
  const subStatusAfterCancel = psql(`select status from "StripeSubscription" where "stripeSubscriptionId"='${stripeSubId}';`);
  log("StripeSubscriptionがCANCELEDになる", subStatusAfterCancel === "CANCELED");

  // --- プランの変更：前の契約からの連絡でプランが書き戻されない・前の契約は解約する・履歴に誰が変えたか出る ---
  const sendEvent = async (evt) => {
    const body = JSON.stringify({ id: `evt_${Math.random().toString(36).slice(2)}`, object: "event", ...evt });
    const sig = stripe.webhooks.generateTestHeaderString({ payload: body, secret: "whsec_local_dev_placeholder_not_real" });
    return fetch("http://localhost:3000/api/webhooks/stripe", {
      method: "POST",
      headers: { "content-type": "application/json", "stripe-signature": sig },
      body,
    });
  };
  const adminId = psql(`select id from "User" where email='${email}';`);
  const stdSession = `cs_test_std_${Date.now()}`;
  const stdSub = `sub_test_std_${Date.now()}`;
  psql(
    `insert into "StripeSubscription" (id, "companyId", "stripeCheckoutSessionId", "planTier", status, "createdByUserId", "createdAt", "updatedAt") ` +
      `values (gen_random_uuid()::text, '${companyId}', '${stdSession}', 'STANDARD', 'PENDING', '${adminId}', now() - interval '1 minute', now());`,
  );
  await sendEvent({ type: "checkout.session.completed", data: { object: { id: stdSession, mode: "subscription", subscription: stdSub, object: "checkout.session" } } });
  log("スタンダードに申し込むとスタンダードになる", psql(`select "planTier" from "Company" where id='${companyId}';`) === "STANDARD");

  const bizSession = `cs_test_biz_${Date.now()}`;
  const bizSub = `sub_test_biz_${Date.now()}`;
  psql(
    `insert into "StripeSubscription" (id, "companyId", "stripeCheckoutSessionId", "planTier", status, "createdByUserId", "createdAt", "updatedAt") ` +
      `values (gen_random_uuid()::text, '${companyId}', '${bizSession}', 'BUSINESS', 'PENDING', '${adminId}', now(), now());`,
  );
  const logBefore = readFileSync("/tmp/nextdev.log").length;
  await sendEvent({ type: "checkout.session.completed", data: { object: { id: bizSession, mode: "subscription", subscription: bizSub, object: "checkout.session" } } });
  await new Promise((r) => setTimeout(r, 1500));
  log("ビジネスに変えるとビジネスになる", psql(`select "planTier" from "Company" where id='${companyId}';`) === "BUSINESS");
  const stdStatus = psql(`select status from "StripeSubscription" where "stripeSubscriptionId"='${stdSub}';`);
  const triedCancel = stdStatus === "CANCELED" || readFileSync("/tmp/nextdev.log").subarray(logBefore).toString().includes("前の契約の解約に失敗しました");
  log("前の契約（スタンダード）をStripe上で解約しにいく（ローカルではStripeに繋がらないので失敗のログ）", triedCancel);

  // 前の契約の「契約は続いています」の連絡が来ても、ビジネスのまま（以前はここでスタンダードに書き戻っていた）
  await sendEvent({ type: "customer.subscription.updated", data: { object: { id: stdSub, status: "active", object: "subscription" } } });
  log("前の契約の更新の連絡でプランが書き戻されない", psql(`select "planTier" from "Company" where id='${companyId}';`) === "BUSINESS");

  await page.goto("http://localhost:3000/company/wallet");
  await page.getByRole("button", { name: /購入履歴・利用履歴/ }).click();
  const historyText = await page.textContent("body");
  log("履歴に「プラン変更：スタンダード→ビジネス（変えた人）」が出る", historyText.includes("プラン変更：スタンダード→ビジネス（サブスク確認管理者）"));

  // 前の契約が解約済みになり、ビジネスも解約されたら無料へ
  await sendEvent({ type: "customer.subscription.deleted", data: { object: { id: stdSub, status: "canceled", object: "subscription" } } });
  log("前の契約の解約の連絡が来てもビジネスのまま", psql(`select "planTier" from "Company" where id='${companyId}';`) === "BUSINESS");
  await sendEvent({ type: "customer.subscription.deleted", data: { object: { id: bizSub, status: "canceled", object: "subscription" } } });
  log("今の契約が解約されたら無料プランへ", psql(`select "planTier" from "Company" where id='${companyId}';`) === "FREE");
  log(
    "解約で無料になったことも履歴に残る",
    psql(`select count(*) from "PlanChangeEvent" where "companyId"='${companyId}' and reason='CANCELED' and "toTier"='FREE';`) !== "0",
  );

  // --- 既存の一回払い（Tee購入）のwebhookフローが壊れていないことの回帰確認 ---
  const chargeSessionId = `cs_test_payment_${Date.now()}`;
  const teeAmount = 20;
  psql(
    `insert into "StripeCharge" (id, "companyId", "stripePaymentIntentId", "yenAmount", "teeAmount", status, "createdAt") ` +
      `values (gen_random_uuid()::text, '${companyId}', '${chargeSessionId}', ${teeAmount * 100}, ${teeAmount}, 'PENDING', now());`,
  );
  const chargePayload = JSON.stringify({
    id: `evt_test_charge_${Date.now()}`,
    object: "event",
    type: "checkout.session.completed",
    data: { object: { id: chargeSessionId, mode: "payment", payment_status: "paid", object: "checkout.session" } },
  });
  const chargeHeader = stripe.webhooks.generateTestHeaderString({
    payload: chargePayload,
    secret: "whsec_local_dev_placeholder_not_real",
  });
  const chargeResp = await fetch("http://localhost:3000/api/webhooks/stripe", {
    method: "POST",
    headers: { "content-type": "application/json", "stripe-signature": chargeHeader },
    body: chargePayload,
  });
  log("一回払い（Tee購入）のcheckout完了イベントも引き続き受理される", chargeResp.status === 200);
  const balance = Number(psql(`select "teeBalance" from "Company" where id='${companyId}';`));
  log("一回払いのTeeが引き続き正しく反映される（0→20）", balance === teeAmount);
  const chargeStatus = psql(`select status from "StripeCharge" where "stripePaymentIntentId"='${chargeSessionId}';`);
  log("StripeChargeが引き続きSUCCEEDEDになる", chargeStatus === "SUCCEEDED");
  const planTierUnaffected = psql(`select "planTier" from "Company" where id='${companyId}';`);
  log("Tee購入はplanTierに影響しない（FREEのまま）", planTierUnaffected === "FREE");

  console.log(process.exitCode ? "SUBSCRIPTION CHECKOUT SMOKE TEST HAD FAILURES" : "SUBSCRIPTION CHECKOUT SMOKE TEST PASSED");
} catch (err) {
  console.error("SUBSCRIPTION CHECKOUT SMOKE TEST FAILED", err);
  process.exitCode = 1;
} finally {
  await browser.close();
}
