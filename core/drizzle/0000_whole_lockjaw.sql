CREATE TABLE `briefs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`kind` text NOT NULL,
	`for_date` text NOT NULL,
	`summary` text NOT NULL,
	`first_item_id` text,
	`needs_you` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `briefs_kind_for_date_unique` ON `briefs` (`kind`,`for_date`);--> statement-breakpoint
CREATE TABLE `calendar_events` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`starts_at` integer NOT NULL,
	`ends_at` integer NOT NULL,
	`calendar` text,
	`all_day` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE `corrections` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`item_id` text NOT NULL,
	`verdict` text NOT NULL,
	`from_address` text NOT NULL,
	`subject` text NOT NULL,
	`summary` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `interrupts` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`item_id` text NOT NULL,
	`sent_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `interrupts_item_id_unique` ON `interrupts` (`item_id`);--> statement-breakpoint
CREATE TABLE `items` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`source_id` text NOT NULL,
	`area` text,
	`title` text NOT NULL,
	`from_name` text,
	`from_address` text,
	`last_activity_at` integer NOT NULL,
	`state` text DEFAULT 'open' NOT NULL,
	`state_changed_at` integer,
	`later_until` integer,
	`pre_existing` integer DEFAULT 0 NOT NULL,
	`pinned` integer DEFAULT 0 NOT NULL,
	`seen_at` integer,
	`task_added_at` integer,
	`sort_kind` text,
	`urgency` text,
	`summary` text,
	`next_step` text,
	`confidence` real,
	`sorted_at` integer,
	`task_json` text
);
--> statement-breakpoint
CREATE TABLE `jobs` (
	`name` text PRIMARY KEY NOT NULL,
	`next_run` integer,
	`last_run` integer,
	`last_error` text
);
--> statement-breakpoint
CREATE TABLE `mailboxes` (
	`id` text PRIMARY KEY NOT NULL,
	`address` text NOT NULL,
	`label` text NOT NULL,
	`area` text NOT NULL,
	`kind` text NOT NULL,
	`host` text,
	`port` integer,
	`added_at` integer NOT NULL,
	`cursor_uid` integer,
	`uid_validity` integer
);
--> statement-breakpoint
CREATE TABLE `messages` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`item_id` text NOT NULL,
	`mailbox_id` text NOT NULL,
	`uid` integer NOT NULL,
	`message_id` text NOT NULL,
	`in_reply_to` text,
	`from_name` text,
	`from_address` text NOT NULL,
	`subject` text NOT NULL,
	`received_at` integer NOT NULL,
	`text` text,
	`attachments` text NOT NULL,
	`flags` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `sender_rules` (
	`address` text PRIMARY KEY NOT NULL,
	`rule` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `settings` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text
);
--> statement-breakpoint
CREATE TABLE `sources` (
	`id` text PRIMARY KEY NOT NULL,
	`label` text NOT NULL,
	`last_ok_at` integer,
	`last_error` text,
	`failing_since` integer
);
--> statement-breakpoint
CREATE TABLE `usage` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`model` text NOT NULL,
	`input_tokens` integer NOT NULL,
	`output_tokens` integer NOT NULL,
	`cost_usd` real NOT NULL,
	`at` integer NOT NULL
);
