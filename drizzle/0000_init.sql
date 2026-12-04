CREATE TYPE "public"."call_origin" AS ENUM('PREFETCH', 'MODEL');--> statement-breakpoint
CREATE TYPE "public"."input_source" AS ENUM('USER', 'DEFAULT', 'SYSTEM', 'TOOL');--> statement-breakpoint
CREATE TYPE "public"."input_trust" AS ENUM('TRUSTED', 'UNTRUSTED');--> statement-breakpoint
CREATE TYPE "public"."output_mode" AS ENUM('JSON', 'TEXT');--> statement-breakpoint
CREATE TYPE "public"."run_status" AS ENUM('RUNNING', 'SUCCEEDED', 'FAILED', 'REFUSED', 'INPUT_UNRESOLVED');--> statement-breakpoint
CREATE TYPE "public"."step_kind" AS ENUM('INPUT', 'TOOL_CALL', 'LLM_CALL', 'VALIDATION', 'GUARD');--> statement-breakpoint
CREATE TYPE "public"."system_input_key" AS ENUM('now', 'timezone');--> statement-breakpoint
CREATE TABLE "agent_inputs" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "agent_inputs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"agent_id" bigint NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"source" "input_source" NOT NULL,
	"schema" jsonb NOT NULL,
	"required" boolean DEFAULT true NOT NULL,
	"trust" "input_trust" NOT NULL,
	"expose_to_model" boolean DEFAULT true NOT NULL,
	"max_chars" integer DEFAULT 12000 NOT NULL,
	"overridable" boolean DEFAULT false NOT NULL,
	"default_value" jsonb,
	"system_key" "system_input_key",
	"tool_id" bigint,
	"args_mapping" jsonb,
	CONSTRAINT "agent_inputs_tool_fields_chk" CHECK (("agent_inputs"."source" = 'TOOL') = ("agent_inputs"."tool_id" IS NOT NULL AND "agent_inputs"."args_mapping" IS NOT NULL)),
	CONSTRAINT "agent_inputs_tool_fields_absent_chk" CHECK ("agent_inputs"."source" = 'TOOL' OR ("agent_inputs"."tool_id" IS NULL AND "agent_inputs"."args_mapping" IS NULL)),
	CONSTRAINT "agent_inputs_system_key_chk" CHECK (("agent_inputs"."source" = 'SYSTEM') = ("agent_inputs"."system_key" IS NOT NULL)),
	CONSTRAINT "agent_inputs_default_value_chk" CHECK (("agent_inputs"."source" = 'DEFAULT') = ("agent_inputs"."default_value" IS NOT NULL)),
	CONSTRAINT "agent_inputs_overridable_chk" CHECK (NOT "agent_inputs"."overridable" OR "agent_inputs"."source" IN ('DEFAULT', 'TOOL')),
	CONSTRAINT "agent_inputs_max_chars_chk" CHECK ("agent_inputs"."max_chars" > 0)
);
--> statement-breakpoint
CREATE TABLE "agent_revisions" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "agent_revisions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"agent_id" bigint NOT NULL,
	"revision" integer NOT NULL,
	"snapshot" jsonb NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_run_steps" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "agent_run_steps_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"run_id" bigint NOT NULL,
	"idx" integer NOT NULL,
	"kind" "step_kind" NOT NULL,
	"name" text NOT NULL,
	"origin" "call_origin",
	"ok" boolean NOT NULL,
	"code" text,
	"ms" integer,
	"bytes" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_run_steps_origin_chk" CHECK (("agent_run_steps"."kind" = 'TOOL_CALL') = ("agent_run_steps"."origin" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "agent_runs" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "agent_runs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"agent_id" bigint NOT NULL,
	"agent_revision" integer NOT NULL,
	"client_key" text NOT NULL,
	"subject" text NOT NULL,
	"status" "run_status" DEFAULT 'RUNNING' NOT NULL,
	"fail_reason" text,
	"provider" text,
	"model" text,
	"prompt_tokens" integer DEFAULT 0 NOT NULL,
	"completion_tokens" integer DEFAULT 0 NOT NULL,
	"latency_ms" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "agent_tools" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "agent_tools_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"agent_id" bigint NOT NULL,
	"tool_id" bigint NOT NULL,
	"expose_as" text NOT NULL,
	"description_override" text,
	"max_calls" integer DEFAULT 3 NOT NULL,
	CONSTRAINT "agent_tools_expose_as_format_chk" CHECK ("agent_tools"."expose_as" ~ '^[a-z][a-z0-9_]{0,63}$'),
	CONSTRAINT "agent_tools_max_calls_chk" CHECK ("agent_tools"."max_calls" > 0)
);
--> statement-breakpoint
CREATE TABLE "agents" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "agents_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"key" text NOT NULL,
	"client_key" text NOT NULL,
	"description" text NOT NULL,
	"instructions" text NOT NULL,
	"output_mode" "output_mode" NOT NULL,
	"output_schema" jsonb,
	"fallback_output" jsonb NOT NULL,
	"model" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"limits" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agents_key_unique" UNIQUE("key"),
	CONSTRAINT "agents_key_namespace_chk" CHECK (starts_with("agents"."key", "agents"."client_key" || '.')),
	CONSTRAINT "agents_json_output_has_schema_chk" CHECK ("agents"."output_mode" <> 'JSON' OR "agents"."output_schema" IS NOT NULL),
	CONSTRAINT "agents_revision_positive_chk" CHECK ("agents"."revision" > 0)
);
--> statement-breakpoint
CREATE TABLE "tool_providers" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "tool_providers_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"key" text NOT NULL,
	"client_key" text NOT NULL,
	"base_url" text NOT NULL,
	"secret_env_var" text NOT NULL,
	"timeout_ms" integer DEFAULT 5000 NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tool_providers_key_unique" UNIQUE("key")
);
--> statement-breakpoint
CREATE TABLE "tools" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "tools_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"key" text NOT NULL,
	"provider_id" bigint NOT NULL,
	"path" text NOT NULL,
	"description" text NOT NULL,
	"args_schema" jsonb NOT NULL,
	"result_schema" jsonb NOT NULL,
	"max_result_chars" integer DEFAULT 12000 NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tools_key_unique" UNIQUE("key")
);
--> statement-breakpoint
ALTER TABLE "agent_inputs" ADD CONSTRAINT "agent_inputs_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_inputs" ADD CONSTRAINT "agent_inputs_tool_id_tools_id_fk" FOREIGN KEY ("tool_id") REFERENCES "public"."tools"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_revisions" ADD CONSTRAINT "agent_revisions_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_run_steps" ADD CONSTRAINT "agent_run_steps_run_id_agent_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."agent_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD CONSTRAINT "agent_runs_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_tools" ADD CONSTRAINT "agent_tools_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_tools" ADD CONSTRAINT "agent_tools_tool_id_tools_id_fk" FOREIGN KEY ("tool_id") REFERENCES "public"."tools"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tools" ADD CONSTRAINT "tools_provider_id_tool_providers_id_fk" FOREIGN KEY ("provider_id") REFERENCES "public"."tool_providers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_inputs_agent_name_uq" ON "agent_inputs" USING btree ("agent_id","name");--> statement-breakpoint
CREATE INDEX "agent_inputs_tool_id_idx" ON "agent_inputs" USING btree ("tool_id");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_revisions_agent_revision_uq" ON "agent_revisions" USING btree ("agent_id","revision");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_run_steps_run_idx_uq" ON "agent_run_steps" USING btree ("run_id","idx");--> statement-breakpoint
CREATE INDEX "agent_runs_client_created_idx" ON "agent_runs" USING btree ("client_key","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "agent_runs_agent_created_idx" ON "agent_runs" USING btree ("agent_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "agent_runs_client_subject_created_idx" ON "agent_runs" USING btree ("client_key","subject","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "agent_tools_agent_expose_as_uq" ON "agent_tools" USING btree ("agent_id","expose_as");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_tools_agent_tool_uq" ON "agent_tools" USING btree ("agent_id","tool_id");--> statement-breakpoint
CREATE INDEX "agent_tools_tool_id_idx" ON "agent_tools" USING btree ("tool_id");--> statement-breakpoint
CREATE INDEX "tools_provider_id_idx" ON "tools" USING btree ("provider_id");