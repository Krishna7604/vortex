ALTER TYPE "public"."session_event_type" ADD VALUE 'artifact';--> statement-breakpoint
ALTER TABLE "agent_calls" ADD COLUMN "surface" jsonb;--> statement-breakpoint
ALTER TABLE "agent_tools" ADD COLUMN "surface" jsonb;