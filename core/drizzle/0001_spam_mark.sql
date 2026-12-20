ALTER TABLE `messages` ADD `spam` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
-- Mail stored before the mark existed: only its subject tag can still be read. LIKE ignores ASCII case.
UPDATE `messages` SET `spam` = 1 WHERE EXISTS (
	SELECT 1 FROM (VALUES ('***','***'), ('**','**'), ('*','*'), ('[',']'), ('{','}'), ('(',')')) AS b, (VALUES ('spam'), ('junk')) AS w
	WHERE ltrim(`messages`.`subject`, ' ' || char(9, 10, 13)) LIKE b.column1 || w.column1 || b.column2 || '%'
);--> statement-breakpoint
-- An item in any state whose newest message is marked is stored as the sorter stores marked mail. A pinned item is never touched.
UPDATE `items` SET `sort_kind` = 'noise', `urgency` = 'whenever', `summary` = 'Your mail server marked this as spam.', `next_step` = '', `confidence` = 1,
	`sorted_at` = CAST(strftime('%s', 'now') AS INTEGER) * 1000
WHERE `kind` = 'mail' AND `pinned` = 0 AND `id` IN (
	SELECT m.`item_id` FROM `messages` m WHERE m.`spam` = 1 AND NOT EXISTS (
		SELECT 1 FROM `messages` n WHERE n.`item_id` = m.`item_id` AND (n.`received_at` > m.`received_at` OR (n.`received_at` = m.`received_at` AND n.`id` > m.`id`))
	)
);
