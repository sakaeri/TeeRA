-- CreateTable
CREATE TABLE "PrivateFile" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "uploadedByUserId" TEXT NOT NULL,
    "subjectUserId" TEXT,
    "attachedAt" TIMESTAMP(3),
    "blobUrl" TEXT NOT NULL,
    "encryptionKey" TEXT NOT NULL,
    "contentType" TEXT NOT NULL,
    "legacyUrl" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PrivateFile_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PrivateFile_subjectUserId_idx" ON "PrivateFile"("subjectUserId");

-- CreateIndex
CREATE INDEX "PrivateFile_legacyUrl_idx" ON "PrivateFile"("legacyUrl");
