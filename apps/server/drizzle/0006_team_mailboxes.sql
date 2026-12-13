CREATE TABLE "team_mailboxes" (
	"id" text PRIMARY KEY NOT NULL,
	"team_id" text NOT NULL,
	"address" text NOT NULL,
	"from_name" text,
	"imap_enabled" boolean DEFAULT true NOT NULL,
	"imap_host" text,
	"imap_port" integer DEFAULT 993 NOT NULL,
	"imap_secure" boolean DEFAULT true NOT NULL,
	"imap_user" text,
	"imap_pass" text,
	"imap_folder" text DEFAULT 'INBOX' NOT NULL,
	"imap_checked_at" timestamp with time zone,
	"imap_error" text,
	"smtp_host" text,
	"smtp_port" integer DEFAULT 587 NOT NULL,
	"smtp_secure" boolean DEFAULT false NOT NULL,
	"smtp_user" text,
	"smtp_pass" text,
	"smtp_error" text,
	"configured_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "team_mailboxes_team_id_unique" UNIQUE("team_id"),
	CONSTRAINT "team_mailboxes_address_unique" UNIQUE("address")
);
--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "mailbox_id" text;--> statement-breakpoint
ALTER TABLE "email_outbox" ADD COLUMN "mailbox_id" text;--> statement-breakpoint
ALTER TABLE "team_mailboxes" ADD CONSTRAINT "team_mailboxes_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_mailbox_id_team_mailboxes_id_fk" FOREIGN KEY ("mailbox_id") REFERENCES "public"."team_mailboxes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_outbox" ADD CONSTRAINT "email_outbox_mailbox_id_team_mailboxes_id_fk" FOREIGN KEY ("mailbox_id") REFERENCES "public"."team_mailboxes"("id") ON DELETE set null ON UPDATE no action;