CREATE TABLE "tracker_links" (
	"tracker_id" text NOT NULL,
	"conversation_id" text NOT NULL,
	"created_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tracker_links_tracker_id_conversation_id_pk" PRIMARY KEY("tracker_id","conversation_id")
);
--> statement-breakpoint
ALTER TABLE "conversations" ALTER COLUMN "contact_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "ticket_types" ADD COLUMN "states" jsonb;--> statement-breakpoint
ALTER TABLE "tracker_links" ADD CONSTRAINT "tracker_links_tracker_id_conversations_id_fk" FOREIGN KEY ("tracker_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tracker_links" ADD CONSTRAINT "tracker_links_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tracker_links" ADD CONSTRAINT "tracker_links_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "tracker_links_conversation_idx" ON "tracker_links" USING btree ("conversation_id");--> statement-breakpoint
-- A starter tracker type, like Intercom's: one issue that many customers report.
INSERT INTO "ticket_types" ("id", "name", "icon", "description", "category", "customer_can_create", "attributes", "position")
VALUES ('default-tracker-bug', 'Bug', '🐞', 'One problem that affects many customers. Link their conversations and tickets to it.', 'tracker', false,
  '[{"id":"steps","name":"Steps to reproduce","type":"long_text","required":false,"visibleToCustomer":false,"customerCanEdit":false},{"id":"severity","name":"Severity","type":"list","options":["Low","Medium","High","Critical"],"required":false,"visibleToCustomer":false,"customerCanEdit":false}]'::jsonb,
  100)
ON CONFLICT ("id") DO NOTHING;
