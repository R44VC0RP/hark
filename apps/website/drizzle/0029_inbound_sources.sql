CREATE TABLE `service_alert` (
	`id` text PRIMARY KEY NOT NULL,
	`service_id` text NOT NULL,
	`format` text NOT NULL,
	`action` text NOT NULL,
	`key` text NOT NULL,
	`title` text NOT NULL,
	`severity` text,
	`outcome` text NOT NULL,
	`page_id` text,
	`test` integer DEFAULT false NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`service_id`) REFERENCES `service`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`page_id`) REFERENCES `oncall_page`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `service_alert_service_created_idx` ON `service_alert` (`service_id`,`created_at`);--> statement-breakpoint
ALTER TABLE `event` ADD `format` text;--> statement-breakpoint
ALTER TABLE `oncall_page` ADD `resolved_via` text;--> statement-breakpoint
ALTER TABLE `oncall_page` ADD `test` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `oncall_preference` ADD `last_test_acknowledged_at` integer;--> statement-breakpoint
ALTER TABLE `service` ADD `oncall_group_id` text REFERENCES oncall_group(id) ON UPDATE no action ON DELETE set null;--> statement-breakpoint
CREATE INDEX `service_oncall_group_idx` ON `service` (`oncall_group_id`);