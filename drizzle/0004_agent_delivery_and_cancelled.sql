CREATE TYPE "public"."agent_delivery" AS ENUM('response', 'stream');--> statement-breakpoint
ALTER TYPE "public"."run_status" ADD VALUE 'CANCELLED';--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "delivery" "agent_delivery" DEFAULT 'response' NOT NULL;