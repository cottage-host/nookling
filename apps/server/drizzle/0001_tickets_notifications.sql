CREATE TABLE "notifications" (
	"id" text PRIMARY KEY NOT NULL,
	"contact_id" text NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"url" text,
	"read_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ticket_types" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"icon" text DEFAULT '🎫' NOT NULL,
	"description" text,
	"category" text DEFAULT 'customer' NOT NULL,
	"customer_can_create" boolean DEFAULT false NOT NULL,
	"attributes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"archived" boolean DEFAULT false NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "ticket_type_id" text;--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "ticket_category" text;--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "ticket_state" text;--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "ticket_title" text;--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "ticket_attributes" jsonb;--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "ticket_created_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "linked_conversation_id" text;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "quick_replies" jsonb;--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN "roadmap_position" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "notifications_contact_idx" ON "notifications" USING btree ("contact_id","created_at");--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_ticket_type_id_ticket_types_id_fk" FOREIGN KEY ("ticket_type_id") REFERENCES "public"."ticket_types"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "conversations_ticket_idx" ON "conversations" USING btree ("ticket_state","last_message_at");--> statement-breakpoint
CREATE INDEX "conversations_linked_idx" ON "conversations" USING btree ("linked_conversation_id");