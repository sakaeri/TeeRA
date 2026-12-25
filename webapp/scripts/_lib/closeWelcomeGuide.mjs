import { chromium } from "playwright-core";

// 登録したばかりの会社のホームに出る「ようこそ」のポップアップは、ほかの操作の邪魔になったら「あとで」で閉じる。
// ポップアップそのものを確かめるスモークは welcomeGuide.keep を、ブラウザを開く前に true にする
export const welcomeGuide = { keep: false };

const launch = chromium.launch.bind(chromium);
chromium.launch = async (...args) => {
  const browser = await launch(...args);
  const newContext = browser.newContext.bind(browser);
  const watch = (page) =>
    page.addLocatorHandler(page.getByTestId("welcome-guide"), () => page.getByTestId("welcome-later").click(), { noWaitAfter: true });
  browser.newContext = async (...a) => {
    const context = await newContext(...a);
    const newPage = context.newPage.bind(context);
    context.newPage = async () => {
      const page = await newPage();
      if (!welcomeGuide.keep) await watch(page);
      return page;
    };
    return context;
  };
  browser.newPage = async (...a) => (await browser.newContext(...a)).newPage();
  return browser;
};
