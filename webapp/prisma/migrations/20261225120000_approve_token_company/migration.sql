-- メールの承認リンクを、どの会社に送ったか（承認する会社に送ったリンクだけを受け付ける）
ALTER TABLE "AccountActionToken" ADD COLUMN "companyId" TEXT;
