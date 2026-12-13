-- AlterTable
ALTER TABLE "Session" ADD COLUMN "seriesId" TEXT;

-- CreateIndex
CREATE INDEX "Session_seriesId_idx" ON "Session"("seriesId");
