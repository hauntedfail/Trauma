CREATE TABLE `memory_comments` (
	`id` text PRIMARY KEY NOT NULL,
	`memory_id` text NOT NULL,
	`author` text DEFAULT 'owner' NOT NULL,
	`body` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`memory_id`) REFERENCES `memories`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "memory_comments_author_check" CHECK(length(trim(`author`)) > 0),
	CONSTRAINT "memory_comments_body_check" CHECK(length(trim(`body`)) > 0)
);
--> statement-breakpoint
CREATE INDEX `memory_comments_memory_created_idx` ON `memory_comments` (`memory_id`,`created_at`,`id`);
