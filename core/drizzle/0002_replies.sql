CREATE TABLE `drafts` (
	`item_id` text PRIMARY KEY NOT NULL,
	`answers_message_id` text NOT NULL,
	`body` text,
	`written_at` integer NOT NULL,
	`put_at` integer,
	`failure` text,
	`tries` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE `sent_mail` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`mailbox_id` text NOT NULL,
	`uid` integer NOT NULL,
	`message_id` text NOT NULL,
	`in_reply_to` text,
	`from_address` text NOT NULL,
	`from_name` text,
	`to_addresses` text NOT NULL,
	`subject` text NOT NULL,
	`sent_at` integer NOT NULL,
	`text` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `sent_mail_mailbox_id_message_id_unique` ON `sent_mail` (`mailbox_id`,`message_id`);--> statement-breakpoint
CREATE TABLE `writing` (
	`mailbox_id` text PRIMARY KEY NOT NULL,
	`note` text,
	`note_at` integer,
	`note_tried_at` integer,
	`rules` text DEFAULT '' NOT NULL
);
--> statement-breakpoint
ALTER TABLE `mailboxes` ADD `sent_cursor_uid` integer;--> statement-breakpoint
ALTER TABLE `mailboxes` ADD `sent_uid_validity` integer;--> statement-breakpoint
ALTER TABLE `mailboxes` ADD `sent_read_at` integer;--> statement-breakpoint
ALTER TABLE `messages` ADD `reply_to` text;--> statement-breakpoint
ALTER TABLE `messages` ADD `to_addresses` text;