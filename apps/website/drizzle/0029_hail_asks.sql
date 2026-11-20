CREATE TABLE `ask_attachment` (
	`id` text PRIMARY KEY NOT NULL,
	`interaction_id` text NOT NULL,
	`upload_id` text NOT NULL,
	`position` integer NOT NULL,
	`name` text NOT NULL,
	`caption` text,
	FOREIGN KEY (`interaction_id`) REFERENCES `interaction`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`upload_id`) REFERENCES `ask_upload`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ask_attachment_position_unique` ON `ask_attachment` (`interaction_id`,`position`);--> statement-breakpoint
CREATE INDEX `ask_attachment_upload_idx` ON `ask_attachment` (`upload_id`);--> statement-breakpoint
CREATE TABLE `ask_upload` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`token_id` text,
	`grant_id` text,
	`name` text NOT NULL,
	`size` integer NOT NULL,
	`sha256` text NOT NULL,
	`declared_type` text,
	`content_type` text,
	`kind` text,
	`blob_key` text NOT NULL,
	`status` text NOT NULL,
	`context` text,
	`created_at` integer NOT NULL,
	`ready_at` integer,
	`deleted_at` integer,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`token_id`) REFERENCES `api_token`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`grant_id`) REFERENCES `ask_upload_grant`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `ask_upload_user_sha_idx` ON `ask_upload` (`user_id`,`sha256`,`size`);--> statement-breakpoint
CREATE INDEX `ask_upload_status_created_idx` ON `ask_upload` (`status`,`created_at`);--> statement-breakpoint
CREATE TABLE `ask_upload_grant` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`token_id` text NOT NULL,
	`token_hash` text NOT NULL,
	`max_files` integer NOT NULL,
	`max_bytes` integer NOT NULL,
	`files_used` integer DEFAULT 0 NOT NULL,
	`bytes_used` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`token_id`) REFERENCES `api_token`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ask_upload_grant_token_hash_unique` ON `ask_upload_grant` (`token_hash`);--> statement-breakpoint
CREATE INDEX `ask_upload_grant_user_created_idx` ON `ask_upload_grant` (`user_id`,`created_at`);--> statement-breakpoint
ALTER TABLE `interaction` ADD `format` text;--> statement-breakpoint
ALTER TABLE `interaction` ADD `priority` text;--> statement-breakpoint
ALTER TABLE `interaction` ADD `body` text;--> statement-breakpoint
ALTER TABLE `interaction` ADD `options` text;--> statement-breakpoint
ALTER TABLE `interaction` ADD `multiple` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `interaction` ADD `links` text;--> statement-breakpoint
ALTER TABLE `interaction` ADD `context` text;--> statement-breakpoint
ALTER TABLE `interaction` ADD `session_id` text;--> statement-breakpoint
ALTER TABLE `interaction` ADD `answer` text;--> statement-breakpoint
ALTER TABLE `interaction` ADD `closed_at` integer;--> statement-breakpoint
ALTER TABLE `interaction` ADD `cancel_reason` text;--> statement-breakpoint
ALTER TABLE `interaction` ADD `withdraw_reason` text;--> statement-breakpoint
ALTER TABLE `interaction` ADD `replaces_id` text;--> statement-breakpoint
ALTER TABLE `interaction` ADD `replaced_by_id` text;--> statement-breakpoint
CREATE INDEX `interaction_token_closed_idx` ON `interaction` (`requester_token_id`,`closed_at`,`id`);--> statement-breakpoint
CREATE INDEX `interaction_status_expiry_idx` ON `interaction` (`status`,`expires_at`);--> statement-breakpoint
CREATE INDEX `interaction_token_session_idx` ON `interaction` (`requester_token_id`,`session_id`);--> statement-breakpoint
-- Agent prompts that expired more than a day ago and were never read are
-- expired here, silently: the new 30-s sweeper only looks back one day, so it
-- doesn't report a backlog of old closes on its first run.
UPDATE `interaction` SET `status` = 'expired', `closed_at` = `expires_at` WHERE `status` = 'pending' AND `requester_token_id` IS NOT NULL AND `presentation` = 'notification' AND `expires_at` <= (CAST(strftime('%s', 'now') AS INTEGER) - 86400) * 1000;
