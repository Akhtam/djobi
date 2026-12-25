ALTER TABLE "applications" ADD COLUMN "stage_history" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN "resume_profile" jsonb;