-- スタッフが❤️を押した販促品（足すだけ）
CREATE TABLE "PromoFavorite" (
    "staffUserId" TEXT NOT NULL,
    "promoItemId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PromoFavorite_pkey" PRIMARY KEY ("staffUserId","promoItemId")
);

CREATE INDEX "PromoFavorite_promoItemId_idx" ON "PromoFavorite"("promoItemId");

ALTER TABLE "PromoFavorite" ADD CONSTRAINT "PromoFavorite_staffUserId_fkey" FOREIGN KEY ("staffUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "PromoFavorite" ADD CONSTRAINT "PromoFavorite_promoItemId_fkey" FOREIGN KEY ("promoItemId") REFERENCES "PromoItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;
