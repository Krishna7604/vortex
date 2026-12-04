ALTER TYPE "public"."step_kind" ADD VALUE 'AGENT_CALL';--> statement-breakpoint
CREATE TABLE "agent_calls" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "agent_calls_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"agent_id" bigint NOT NULL,
	"child_agent_id" bigint NOT NULL,
	"expose_as" text NOT NULL,
	"description_override" text,
	"max_calls" integer DEFAULT 3 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agent_runs" ADD COLUMN "parent_run_id" bigint;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD COLUMN "depth" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_calls" ADD CONSTRAINT "agent_calls_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_calls" ADD CONSTRAINT "agent_calls_child_agent_id_agents_id_fk" FOREIGN KEY ("child_agent_id") REFERENCES "public"."agents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_calls_agent_expose_as_uq" ON "agent_calls" USING btree ("agent_id","expose_as");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_calls_agent_child_uq" ON "agent_calls" USING btree ("agent_id","child_agent_id");--> statement-breakpoint
CREATE INDEX "agent_calls_child_agent_id_idx" ON "agent_calls" USING btree ("child_agent_id");--> statement-breakpoint
ALTER TABLE "agent_runs" ADD CONSTRAINT "agent_runs_parent_run_id_agent_runs_id_fk" FOREIGN KEY ("parent_run_id") REFERENCES "public"."agent_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_runs_parent_run_id_idx" ON "agent_runs" USING btree ("parent_run_id");