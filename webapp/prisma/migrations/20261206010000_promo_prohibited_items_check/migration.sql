-- 販促品の登録時に「登録できない商品ではありません」に✅した日時と人
ALTER TABLE "PromoItem" ADD COLUMN IF NOT EXISTS "prohibitedItemsCheckedAt" TIMESTAMP(3);
ALTER TABLE "PromoItem" ADD COLUMN IF NOT EXISTS "prohibitedItemsCheckedByUserId" TEXT;
