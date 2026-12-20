import { integer, real, sqliteTable, text, unique } from "drizzle-orm/sqlite-core";

// All times are integer milliseconds. Property names are the snake_case column names on purpose.
const id = () => integer("id").primaryKey({ autoIncrement: true });

export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: text("value", { mode: "json" }).$type<unknown>(), // nullable: a setting may be set to null
});

export const sources = sqliteTable("sources", {
  id: text("id").primaryKey(), // mail:<mailboxId>, calendar, todohd
  label: text("label").notNull(),
  last_ok_at: integer("last_ok_at"),
  last_error: text("last_error"),
  failing_since: integer("failing_since"),
});

export const mailboxes = sqliteTable("mailboxes", {
  id: text("id").primaryKey(),
  address: text("address").notNull(),
  label: text("label").notNull(),
  area: text("area").notNull(),
  kind: text("kind", { enum: ["password", "google", "microsoft"] }).notNull(),
  host: text("host"),
  port: integer("port"),
  added_at: integer("added_at").notNull(),
  cursor_uid: integer("cursor_uid"),
  uid_validity: integer("uid_validity"),
  sent_cursor_uid: integer("sent_cursor_uid"),
  sent_uid_validity: integer("sent_uid_validity"),
  sent_read_at: integer("sent_read_at"),
});

export const items = sqliteTable("items", {
  id: text("id").primaryKey(),
  kind: text("kind", { enum: ["mail", "task"] }).notNull(),
  source_id: text("source_id").notNull(),
  area: text("area"),
  title: text("title").notNull(),
  from_name: text("from_name"),
  from_address: text("from_address"),
  last_activity_at: integer("last_activity_at").notNull(),
  state: text("state", { enum: ["open", "done", "later", "handled_elsewhere"] }).notNull().default("open"),
  state_changed_at: integer("state_changed_at"),
  later_until: integer("later_until"),
  pre_existing: integer("pre_existing").notNull().default(0),
  pinned: integer("pinned").notNull().default(0),
  seen_at: integer("seen_at"),
  task_added_at: integer("task_added_at"),
  sort_kind: text("sort_kind"),
  urgency: text("urgency"),
  summary: text("summary"),
  next_step: text("next_step"),
  confidence: real("confidence"),
  sorted_at: integer("sorted_at"),
  task_json: text("task_json", { mode: "json" }).$type<unknown>(),
});

export const messages = sqliteTable("messages", {
  id: id(),
  item_id: text("item_id").notNull(),
  mailbox_id: text("mailbox_id").notNull(),
  uid: integer("uid").notNull(), // 0 = unknown: lost when the server renumbered (IMAP uids start at 1)
  message_id: text("message_id").notNull(),
  in_reply_to: text("in_reply_to"),
  from_name: text("from_name"),
  from_address: text("from_address").notNull(),
  subject: text("subject").notNull(),
  received_at: integer("received_at").notNull(),
  text: text("text"), // nullable: old text is deleted, the row stays
  attachments: text("attachments", { mode: "json" }).notNull().$type<unknown[]>(),
  flags: text("flags", { mode: "json" }).notNull().$type<string[]>(),
  spam: integer("spam").notNull().default(0), // 1 = the mail server marked it as spam
  reply_to: text("reply_to"),
  to_addresses: text("to_addresses", { mode: "json" }).$type<string[]>(), // To then Cc; null = read before recipients were kept
});

export const sent_mail = sqliteTable(
  "sent_mail",
  {
    id: id(),
    mailbox_id: text("mailbox_id").notNull(),
    uid: integer("uid").notNull(),
    message_id: text("message_id").notNull(),
    in_reply_to: text("in_reply_to"),
    from_address: text("from_address").notNull(),
    from_name: text("from_name"),
    to_addresses: text("to_addresses", { mode: "json" }).notNull().$type<string[]>(),
    subject: text("subject").notNull(),
    sent_at: integer("sent_at").notNull(),
    text: text("text"),
  },
  (t) => [unique().on(t.mailbox_id, t.message_id)],
);

export const drafts = sqliteTable("drafts", {
  item_id: text("item_id").primaryKey(),
  answers_message_id: text("answers_message_id").notNull(),
  body: text("body"),
  written_at: integer("written_at").notNull(),
  put_at: integer("put_at"),
  failure: text("failure", { enum: ["failed", "refused", "spend_cap"] }),
  tries: integer("tries").notNull().default(0),
});

export const writing = sqliteTable("writing", {
  mailbox_id: text("mailbox_id").primaryKey(),
  note: text("note"),
  note_at: integer("note_at"),
  note_tried_at: integer("note_tried_at"),
  rules: text("rules").notNull().default(""),
});

export const briefs = sqliteTable(
  "briefs",
  {
    id: id(),
    kind: text("kind").notNull(),
    for_date: text("for_date").notNull(),
    summary: text("summary").notNull(),
    first_item_id: text("first_item_id"),
    needs_you: text("needs_you", { mode: "json" }).notNull().$type<{ itemId: string; line: string }[]>(),
    created_at: integer("created_at").notNull(),
  },
  (t) => [unique().on(t.kind, t.for_date)],
);

export const corrections = sqliteTable("corrections", {
  id: id(),
  item_id: text("item_id").notNull(),
  verdict: text("verdict", { enum: ["not_needed", "needed"] }).notNull(),
  from_address: text("from_address").notNull(),
  subject: text("subject").notNull(),
  summary: text("summary").notNull(),
  created_at: integer("created_at").notNull(),
});

export const sender_rules = sqliteTable("sender_rules", {
  address: text("address").primaryKey(),
  rule: text("rule", { enum: ["always_show", "never_interrupt"] }).notNull(),
});

export const reviews = sqliteTable("reviews", {
  id: id(),
  for_date: text("for_date").notNull().unique(), // the Sunday, ymd
  created_at: integer("created_at").notNull(),
  outcome: text("outcome", { enum: ["rules", "no_rules", "not_enough", "over_cap", "failed"] }).notNull(),
  mails: integer("mails").notNull(), // counts cover the 7 days before the review
  shown_not_needed: integer("shown_not_needed").notNull(),
  needed_hidden: integer("needed_hidden").notNull(),
});

export const learned_rules = sqliteTable("learned_rules", {
  id: id(),
  review_id: integer("review_id").notNull(),
  rule: text("rule").notNull(),
  evidence: text("evidence").notNull(),
  status: text("status", { enum: ["offered", "accepted", "rejected", "expired", "removed"] }).notNull(),
  created_at: integer("created_at").notNull(),
  answered_at: integer("answered_at"),
});

export const interrupts = sqliteTable("interrupts", {
  id: id(),
  item_id: text("item_id").notNull().unique(),
  sent_at: integer("sent_at").notNull(),
});

export const usage = sqliteTable("usage", {
  id: id(),
  model: text("model").notNull(),
  input_tokens: integer("input_tokens").notNull(),
  output_tokens: integer("output_tokens").notNull(),
  cost_usd: real("cost_usd").notNull(),
  at: integer("at").notNull(),
});

export const jobs = sqliteTable("jobs", {
  name: text("name").primaryKey(),
  next_run: integer("next_run"),
  last_run: integer("last_run"),
  last_error: text("last_error"),
});

export const calendar_events = sqliteTable("calendar_events", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  starts_at: integer("starts_at").notNull(),
  ends_at: integer("ends_at").notNull(),
  calendar: text("calendar"),
  all_day: integer("all_day").notNull().default(0),
});

export type MailboxRow = typeof mailboxes.$inferSelect;
export type ItemRow = typeof items.$inferSelect;
export type MessageRow = typeof messages.$inferSelect;
export type SentRow = typeof sent_mail.$inferSelect;
export type DraftRow = typeof drafts.$inferSelect;
