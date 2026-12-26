-- CreateEnum
CREATE TYPE "TokenPurpose" AS ENUM ('PASSWORD_RESET', 'EMAIL_VERIFY', 'TWO_FACTOR');

-- AlterTable
ALTER TABLE "PasswordResetToken" ADD COLUMN "purpose" "TokenPurpose" NOT NULL DEFAULT 'PASSWORD_RESET',
ADD COLUMN "codeHash" TEXT,
ADD COLUMN "attempts" INTEGER NOT NULL DEFAULT 0;

-- The two-factor switch used to do nothing. Now that it is enforced, start everyone
-- off so nobody is surprised by a sign-in code they never tested.
UPDATE "User" SET "twoFactorEnabled" = false WHERE "twoFactorEnabled" = true;
