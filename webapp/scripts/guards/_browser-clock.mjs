import { chromium } from "playwright-core";

// calc.sh から --import で読む。ブラウザは faketime を通すと極端に遅くなるので外し、
// 代わりにページの中の Date を同じだけずらす（GUARD_CLOCK_OFFSET 秒）。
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

const launch = chromium.launch.bind(chromium);
chromium.launch = async (options = {}) => {
  const browser = await launch({ ...options, env: { ...process.env, LD_PRELOAD: "" } });
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (...args) => {
    const context = await newContext(...args);
    await context.addInitScript(shiftDate, offset);
    return context;
  };
  browser.newPage = async (...args) => (await browser.newContext(...args)).newPage();
  return browser;
};
