ALTER TABLE "agent_inputs" DROP CONSTRAINT "agent_inputs_tool_fields_chk";--> statement-breakpoint
ALTER TABLE "agent_inputs" DROP CONSTRAINT "agent_inputs_tool_fields_absent_chk";--> statement-breakpoint
ALTER TABLE "agent_inputs" DROP CONSTRAINT "agent_inputs_system_key_chk";--> statement-breakpoint
ALTER TABLE "agent_inputs" DROP CONSTRAINT "agent_inputs_default_value_chk";--> statement-breakpoint
ALTER TABLE "agent_inputs" DROP CONSTRAINT "agent_inputs_overridable_chk";--> statement-breakpoint
ALTER TABLE "agent_inputs" DROP CONSTRAINT "agent_inputs_max_chars_chk";--> statement-breakpoint
ALTER TABLE "agent_run_steps" DROP CONSTRAINT "agent_run_steps_origin_chk";--> statement-breakpoint
ALTER TABLE "agent_tools" DROP CONSTRAINT "agent_tools_expose_as_format_chk";--> statement-breakpoint
ALTER TABLE "agent_tools" DROP CONSTRAINT "agent_tools_max_calls_chk";--> statement-breakpoint
ALTER TABLE "agents" DROP CONSTRAINT "agents_key_namespace_chk";--> statement-breakpoint
ALTER TABLE "agents" DROP CONSTRAINT "agents_json_output_has_schema_chk";--> statement-breakpoint
ALTER TABLE "agents" DROP CONSTRAINT "agents_revision_positive_chk";