CREATE TABLE `learned_rules` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`review_id` integer NOT NULL,
	`rule` text NOT NULL,
	`evidence` text NOT NULL,
	`status` text NOT NULL,
	`created_at` integer NOT NULL,
	`answered_at` integer
);
--> statement-breakpoint
CREATE TABLE `reviews` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`for_date` text NOT NULL,
	`created_at` integer NOT NULL,
	`outcome` text NOT NULL,
	`mails` integer NOT NULL,
	`shown_not_needed` integer NOT NULL,
	`needed_hidden` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `reviews_for_date_unique` ON `reviews` (`for_date`);