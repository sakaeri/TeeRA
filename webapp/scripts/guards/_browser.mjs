import { chromium } from "playwright-core";

// calc.sh から --import で読む。
// 1) 日付：ブラウザは faketime を通すと極端に遅くなるので外し、
// 代わりにページの中の Date を同じだけずらす（GUARD_CLOCK_OFFSET 秒）。
// 2) 待ち方：テストには「保存して0.8秒待つ」のような決め打ちが多く、遅い機械だと間に合わない。
//    決めた時間を待った後、まだ終わっていない保存があれば、終わるまで（最長15秒）待つ。
const offset = Number(process.env.GUARD_CLOCK_OFFSET) * 1000;

const shiftDate = (ms) => {
  const Real = Date;
  globalThis.Date = new Proxy(Real, {
    construct: (target, args, self) => Reflect.construct(target, args.length ? args : [Real.now() + ms], self),
    apply: () => new Real(Real.now() + ms).toString(),
    get: (target, key) => (key === "now" ? () => Real.now() + ms : Reflect.get(target, key)),
  });
  Real.prototype.constructor = globalThis.Date;
};

const waitForRequests = (page) => {
  const pending = new Set();
  page.on("request", (r) => r.method() === "POST" && pending.add(r)); // 保存など
  page.on("requestfinished", (r) => pending.delete(r));
  page.on("requestfailed", (r) => pending.delete(r));
  const wait = page.waitForTimeout.bind(page);
  page.waitForTimeout = async (ms) => {
    await wait(ms);
    if (pending.size === 0) return;
    for (let i = 0; i < 150 && pending.size > 0; i++) await wait(100);
    pending.clear(); // 終わらない保存を、次からも待ち続けない
    await wait(200); // 届いた結果が画面に出るまで
  };
};

const launch = chromium.launch.bind(chromium);
chromium.launch = async (options = {}) => {
  const browser = await launch({ ...options, env: { ...process.env, LD_PRELOAD: "" } });
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (...args) => {
    const context = await newContext(...args);
    await context.addInitScript(shiftDate, offset);
    context.on("page", waitForRequests);
    return context;
  };
  browser.newPage = async (...args) => (await browser.newContext(...args)).newPage();
  return browser;
};
