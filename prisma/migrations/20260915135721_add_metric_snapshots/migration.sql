-- AlterTable
ALTER TABLE "PostTarget" ADD COLUMN "metricsCheckedAt" DATETIME;
ALTER TABLE "PostTarget" ADD COLUMN "metricsError" TEXT;

-- CreateTable
CREATE TABLE "MetricSnapshot" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "targetId" TEXT NOT NULL,
    "fetchedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "impressions" INTEGER,
    "uniqueImpressions" INTEGER,
    "reactions" INTEGER,
    "comments" INTEGER,
    "reshares" INTEGER,
    "clicks" INTEGER,
    CONSTRAINT "MetricSnapshot_targetId_fkey" FOREIGN KEY ("targetId") REFERENCES "PostTarget" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "MetricSnapshot_targetId_fetchedAt_idx" ON "MetricSnapshot"("targetId", "fetchedAt");
