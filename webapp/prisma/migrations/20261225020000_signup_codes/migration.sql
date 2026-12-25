-- 会社を作るための申込コード（営業代行に渡すURL・トップページからの申し込み）
CREATE TABLE "SignupCode" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "forUserId" TEXT,
    "companyName" TEXT,
    "phoneNumber" TEXT,
    "disabledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SignupCode_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "SignupCode_code_key" ON "SignupCode"("code");
CREATE INDEX "SignupCode_forUserId_idx" ON "SignupCode"("forUserId");

ALTER TABLE "SignupCode" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "User" ADD COLUMN "signupCodeId" TEXT;
ALTER TABLE "Company" ADD COLUMN "signupCodeId" TEXT;
CREATE INDEX "Company_signupCodeId_idx" ON "Company"("signupCodeId");

ALTER TABLE "SignupCode" ADD CONSTRAINT "SignupCode_forUserId_fkey" FOREIGN KEY ("forUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "User" ADD CONSTRAINT "User_signupCodeId_fkey" FOREIGN KEY ("signupCodeId") REFERENCES "SignupCode"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Company" ADD CONSTRAINT "Company_signupCodeId_fkey" FOREIGN KEY ("signupCodeId") REFERENCES "SignupCode"("id") ON DELETE SET NULL ON UPDATE CASCADE;
