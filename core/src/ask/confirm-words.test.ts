import { expect, test } from "bun:test";
import { decision, normalise } from "./confirm-words";

test("yes words, and the button's own words, are yes", () => {
  for (const s of ["yes", "Yes.", "YES!", " yes ", "Yes, please", "go ahead.", "Do it!", "Assign task", "assign task."]) expect(decision(s, "Assign task")).toBe("yes");
});

test("no words are no", () => {
  for (const s of ["no", "No.", "Not now", "Don't", "cancel", "leave it"]) expect(decision(s, "Assign task")).toBe("no");
});

test("anything else, including an empty question, is neither", () => {
  for (const s of ["yes, and how many tickets", "yes yes", "yesterday", "no idea who has it", "assign it to Sam", ""]) expect(decision(s, "Assign task")).toBeNull();
  expect(decision("", "")).toBeNull(); // an empty button word never matches an empty question
});

test("a button word that is also a no word is not a decision", () => {
  expect(decision("cancel", "Cancel")).toBeNull();
});

test("normalise lowercases, drops everything but letters, digits and spaces, and collapses spaces", () => {
  expect(normalise("  Don't   Do-It!\n")).toBe("dont doit");
  expect(normalise("Ünï 42")).toBe("ünï 42");
});
