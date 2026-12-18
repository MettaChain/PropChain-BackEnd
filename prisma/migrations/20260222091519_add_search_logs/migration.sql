-- validate-migrations: allow-destructive approved-by: authenticeasy-sys reason: ADD VALUE is a safe, non-destructive enum extension; existing rows are unaffected
-- AlterEnum
ALTER TYPE "PropertyStatus" ADD VALUE 'PUBLISHED';
