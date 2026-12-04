DROP INDEX "agent_runs_client_created_idx";--> statement-breakpoint
DROP INDEX "agent_runs_client_subject_created_idx";--> statement-breakpoint
ALTER TABLE "agent_runs" ALTER COLUMN "client_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "agents" ALTER COLUMN "owner_client_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "tool_providers" ALTER COLUMN "owner_client_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_runs" DROP COLUMN "client_key";--> statement-breakpoint
ALTER TABLE "agents" DROP COLUMN "client_key";--> statement-breakpoint
ALTER TABLE "tool_providers" DROP COLUMN "client_key";--> statement-breakpoint
ALTER TABLE "tool_providers" DROP COLUMN "secret_env_var";