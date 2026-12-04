CREATE TYPE "public"."agent_kind" AS ENUM('TASK', 'CHAT');--> statement-breakpoint
CREATE TYPE "public"."session_event_type" AS ENUM('user_message', 'assistant_message', 'tool_call', 'tool_result', 'agent_call', 'agent_result', 'error', 'cancelled');--> statement-breakpoint
CREATE TABLE "session_events" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "session_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"session_id" uuid NOT NULL,
	"turn_id" bigint NOT NULL,
	"seq" integer NOT NULL,
	"type" "session_event_type" NOT NULL,
	"name" text,
	"call_id" text,
	"sub_run_id" bigint,
	"status" text,
	"ciphertext" text NOT NULL,
	"iv" text NOT NULL,
	"tag" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "session_turns" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "session_turns_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"session_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"run_id" bigint,
	"status" "run_status" DEFAULT 'RUNNING' NOT NULL,
	"fail_reason" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"client_id" bigint NOT NULL,
	"agent_id" bigint NOT NULL,
	"subject" text NOT NULL,
	"title" text,
	"locked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_activity_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "kind" "agent_kind" DEFAULT 'TASK' NOT NULL;--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "memory" jsonb;--> statement-breakpoint
ALTER TABLE "session_events" ADD CONSTRAINT "session_events_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session_events" ADD CONSTRAINT "session_events_turn_id_session_turns_id_fk" FOREIGN KEY ("turn_id") REFERENCES "public"."session_turns"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session_events" ADD CONSTRAINT "session_events_sub_run_id_agent_runs_id_fk" FOREIGN KEY ("sub_run_id") REFERENCES "public"."agent_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session_turns" ADD CONSTRAINT "session_turns_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session_turns" ADD CONSTRAINT "session_turns_run_id_agent_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."agent_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "session_events_session_seq_uq" ON "session_events" USING btree ("session_id","seq");--> statement-breakpoint
CREATE INDEX "session_events_turn_id_idx" ON "session_events" USING btree ("turn_id");--> statement-breakpoint
CREATE INDEX "session_events_sub_run_id_idx" ON "session_events" USING btree ("sub_run_id");--> statement-breakpoint
CREATE UNIQUE INDEX "session_turns_session_seq_uq" ON "session_turns" USING btree ("session_id","seq");--> statement-breakpoint
CREATE INDEX "session_turns_run_id_idx" ON "session_turns" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "session_turns_expires_at_idx" ON "session_turns" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "sessions_client_subject_activity_idx" ON "sessions" USING btree ("client_id","subject","last_activity_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "sessions_agent_id_idx" ON "sessions" USING btree ("agent_id");--> statement-breakpoint
CREATE INDEX "sessions_expires_at_idx" ON "sessions" USING btree ("expires_at");