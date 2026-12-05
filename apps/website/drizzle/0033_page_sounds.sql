ALTER TABLE `oncall_preference` ADD `page_sound` text DEFAULT 'classic' NOT NULL;--> statement-breakpoint
ALTER TABLE `oncall_preference` ADD `critical_volume` real DEFAULT 1 NOT NULL;