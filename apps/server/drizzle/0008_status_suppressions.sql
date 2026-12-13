CREATE TABLE "subscriber_suppressions" (
	"id" text PRIMARY KEY NOT NULL,
	"email" text NOT NULL,
	"topic" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "subscriber_suppressions_email_topic_idx" ON "subscriber_suppressions" USING btree ("email","topic");