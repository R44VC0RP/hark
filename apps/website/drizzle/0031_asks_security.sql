ALTER TABLE `ask_upload` ADD `received_bytes` integer;--> statement-breakpoint
CREATE INDEX `interaction_user_created_idx` ON `interaction` (`user_id`,`created_at`);