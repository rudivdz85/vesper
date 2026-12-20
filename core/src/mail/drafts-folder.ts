import { ImapFlow, type ImapFlowOptions } from "imapflow";
import type { MailboxRow } from "../db/schema";
import { connectClient, type SignIn } from "./imap";

// The one change Vesper ever makes in a mailbox: add a draft to its Drafts folder. This file holds the only
// client type with append and the only append call; imap.ts, the reader, must never name either.
export type DraftClient = Pick<ImapFlow, "connect" | "list" | "append" | "logout" | "close" | "on">;
/** Throws an Error whose message is a fixed sentence. */
export type AppendDraft = (mailbox: MailboxRow, secret: string, raw: Buffer) => Promise<void>;

export const NO_DRAFTS = "I could not find this mailbox's Drafts folder.";
export const NOT_ACCEPTED = "The mail server did not accept the draft.";

type Folder = { path: string; name: string; parentPath: string; specialUse?: string; specialUseSource?: string };

// The folder the server itself marks \Drafts, else a folder named Drafts in any case at the top of the owner's own
// folders (top level, or directly under INBOX as hosted servers have it). ImapFlow also sets specialUse from the folder's
// name at any depth, so only specialUseSource "extension" (the server's own mark) is trusted.
export function draftsPath(folders: Folder[]): string | null {
  const marked = folders.find((f) => f.specialUse === "\\Drafts" && f.specialUseSource === "extension");
  const named = () => folders.find((f) => ["", "inbox"].includes(f.parentPath.toLowerCase()) && f.name.toLowerCase() === "drafts");
  return (marked ?? named())?.path ?? null;
}

export function draftAppender(newClient: (options: ImapFlowOptions) => DraftClient, signIn: SignIn): AppendDraft {
  return async (mailbox, secret, raw) => {
    // Sign-in and connection errors already carry the reader's sentences, so they pass as they are.
    const client = await connectClient(newClient, signIn, mailbox, secret);
    try {
      const path = draftsPath(await client.list());
      if (!path) throw new Error(NO_DRAFTS);
      // No folder is opened: APPEND names its folder, and the folders stay as the server has them.
      if (!(await client.append(path, raw, ["\\Draft", "\\Seen"]))) throw new Error(NOT_ACCEPTED);
    } catch (e) {
      // The name and IMAP codes only: the message can hold the folder path, an address or the server's text.
      const codes = [(e as { code?: unknown })?.code, (e as { serverResponseCode?: unknown })?.serverResponseCode].filter((c) => typeof c === "string");
      console.error(`vesper-core: put in Drafts failed: ${[e instanceof Error ? e.name : "error", ...codes].join(" ")}`);
      // Nothing from the server travels on: a fresh Error with a fixed sentence.
      throw new Error(e instanceof Error && e.message === NO_DRAFTS ? NO_DRAFTS : NOT_ACCEPTED);
    } finally {
      try {
        await client.logout();
      } catch {
        /* the socket is closed below either way; the real outcome is already decided */
      } finally {
        client.close();
      }
    }
  };
}

export const openDraftAppender = (signIn: SignIn): AppendDraft => draftAppender((options) => {
  const client = new ImapFlow(options);
  // An error after connect closes the connection and fails the pending call; left unheard, it would crash the core.
  client.on("error", () => {});
  return client;
}, signIn);
