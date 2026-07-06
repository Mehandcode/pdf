CREATE TABLE "project_assets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"mime" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"sha256" text NOT NULL,
	"width" integer NOT NULL,
	"height" integer NOT NULL,
	"content" "bytea" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_assets_mime_check" CHECK ("project_assets"."mime" IN ('image/png','image/jpeg')),
	CONSTRAINT "project_assets_size_bytes_check" CHECK ("project_assets"."size_bytes" > 0),
	CONSTRAINT "project_assets_dims_check" CHECK ("project_assets"."width" > 0 AND "project_assets"."height" > 0)
);
--> statement-breakpoint
ALTER TABLE "project_assets" ADD CONSTRAINT "project_assets_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "project_assets_project_idx" ON "project_assets" USING btree ("project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "project_assets_project_sha256_uq" ON "project_assets" USING btree ("project_id","sha256");