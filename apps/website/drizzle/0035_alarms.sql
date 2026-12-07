CREATE TABLE `alarm` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`title` text NOT NULL,
	`body` text,
	`url` text,
	`fire_at` integer NOT NULL,
	`next_ring_at` integer,
	`sound` text,
	`urgency` text DEFAULT 'critical' NOT NULL,
	`volume` real,
	`repeat_every_minutes` integer,
	`max_rings` integer DEFAULT 6 NOT NULL,
	`ring_count` integer DEFAULT 0 NOT NULL,
	`status` text DEFAULT 'scheduled' NOT NULL,
	`key` text,
	`source` text,
	`response_token_hash` text,
	`fired_at` integer,
	`snoozed_until` integer,
	`dismissed_at` integer,
	`canceled_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `alarm_due_idx` ON `alarm` (`status`,`next_ring_at`);--> statement-breakpoint
CREATE INDEX `alarm_user_status_fire_idx` ON `alarm` (`user_id`,`status`,`fire_at`);--> statement-breakpoint
CREATE INDEX `alarm_user_key_idx` ON `alarm` (`user_id`,`key`);