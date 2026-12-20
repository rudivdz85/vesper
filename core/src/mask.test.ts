import { expect, test } from "bun:test";
import { mask, maskMail } from "./mask";

const cases: [string, string][] = [
  ["ID 8001015009087 on file", "ID [ID NUMBER] on file"],
  ["card 4111 1111 1111 1111 exp", "card [CARD NUMBER] exp"],
  ["card 4111-1111-1111-1111", "card [CARD NUMBER]"],
  ["Acc no: 62812345678", "Acc no: [ACCOUNT NUMBER]"],
  ["Rekening 1234567", "Rekening [ACCOUNT NUMBER]"],
  ["Your OTP is 482913.", "Your OTP is [CODE]."],
  ["password: hunter2!x", "password: [PASSWORD]"],
  ["Wagwoord is geheim99", "Wagwoord is [PASSWORD]"],
  ["call 0821234567 today", "call [NUMBER] today"],
  ["https://x.test/t/123456789012?a=1", "https://x.test"], // a link keeps scheme and host only,
  ["Total R1 250 000.00 due 2026-12-14 at 07:42", "Total R1 250 000.00 due 2026-12-14 at 07:42"],
  ["Invoice 20261214 for R12,500", "Invoice 20261214 for R12,500"],
  // A label is never a keyword, and its own rule (or a later one) does not reach past it.
  ["Your OTP is 482913. Ref 2026 today", "Your OTP is [CODE]. Ref [CODE] today"],
  ["Acc no: 62812345678 and 7654321", "Acc no: [ACCOUNT NUMBER] and [ACCOUNT NUMBER]"],
  ["Password is abc123 and code 1234 then pin 5678", "Password is [PASSWORD] and code [CODE] then pin [CODE]"],
  ["password: hunter2 and password: swordfish", "password: [PASSWORD] and password: [PASSWORD]"],
  // Labels already in the text (an earlier pass) are inert too.
  ["Acc no: [ACCOUNT NUMBER] and 7654321", "Acc no: [ACCOUNT NUMBER] and 7654321"],
  // A window spans labels from earlier rules (ID, CARD for rule 3; also ACCOUNT for rule 4).
  ["The OTP for account 62812345678 is 482913", "The OTP for account [ACCOUNT NUMBER] is [CODE]"],
  ["Your PIN for card 4111 1111 1111 1111 is 4821", "Your PIN for card [CARD NUMBER] is [CODE]"],
  ["Account 4111111111111111 ref 1234567", "Account [CARD NUMBER] ref [ACCOUNT NUMBER]"],
  // Earlier labels count as zero length when a window is measured (OTP is 37 characters after the keyword).
  ["OTP for your savings acc 1234567 is now 482913", "OTP for your savings acc [ACCOUNT NUMBER] is now [CODE]"],
  ["Code for acc 1234567 from your bank is 482913", "Code for acc [ACCOUNT NUMBER] from your bank is [CODE]"],
  ["482913 is the one we sent re acc 1234567, your OTP", "[CODE] is the one we sent re acc [ACCOUNT NUMBER], your OTP"],
  // The password token runs across labels.
  ["password: Otp1234Secret", "password: [PASSWORD]"],
  ["password: 8001015009087Ab!", "password: [PASSWORD]"],
  ["Your password is: Xy7hunter", "Your password is: [PASSWORD]"],
  ["Password is- abc", "Password is- [PASSWORD]"],
  ["password island", "password island"],
  // Cards: every group covered by a valid 13 to 19 digit window is masked.
  ["ref 10001 4111 1111 1111 1111", "ref [CARD NUMBER]"],
  ["ref 6 4111 1111 1111 1111", "ref [CARD NUMBER]"],
  // Rules 3 and 4 mask every qualifying run in the window, not only the first.
  ["Your OTP for the purchase at Shop 1234 is 482913", "Your OTP for the purchase at Shop [CODE] is [CODE]"],
  // Rule 4: grouped codes, and codes written before the keyword.
  ["Your code is 123 456", "Your code is [CODE]"],
  ["Your code: 12-34-56", "Your code: [CODE]"],
  ["code 12 34 123456789", "code [CODE] [NUMBER]"],
  ["482913 is your OTP", "[CODE] is your OTP"],
  ["123456 is your verification code.", "[CODE] is your verification code."],

  ["OTP [CODE] ref 2026", "OTP [CODE] ref [CODE]"], // a strong keyword reaches every 4 to 8 digit group,
];

test.each(cases)("mask(%p)", (input, expected) => expect(mask(input)).toBe(expected));
test("is idempotent", () => {
  for (const [i] of cases) {
    expect(mask(mask(i))).toBe(mask(i));
  }
});

const edge: [string, string][] = [
  // Rule 1: bounded runs, valid YYMMDD
  ["id 80010150090871 x", "id [NUMBER] x"], // 14 digits is not an ID
  ["id 8013015009087 x", "id [NUMBER] x"], // month 13
  ["id 8001325009087 x", "id [NUMBER] x"], // day 32
  ["id 8000015009087 x", "id [NUMBER] x"], // month 00
  ["id 8001005009087 x", "id [NUMBER] x"], // day 00
  ["id 8012315009087 x", "id [ID NUMBER] x"], // 12 and 31 are valid
  ["id 801201500908 x", "id [NUMBER] x"], // 12 digits, rule 6
  // Rule 2: Luhn, lengths 13 to 19, separators
  ["card 4111 1111 1111 1112 x", "card 4111 1111 1111 1112 x"], // fails Luhn
  ["card 4111111111111111 x", "card [CARD NUMBER] x"],
  ["card 4012888888881881 x", "card [CARD NUMBER] x"],
  ["card 378282246310005 x", "card [CARD NUMBER] x"], // 15 digits
  ["card 4222 2222 2222 2 x", "card [CARD NUMBER] x"], // 13 digits
  ["card 6200000000000005 x", "card [CARD NUMBER] x"],
  ["card 4111\u00a01111\u00a01111\u00a01111 exp", "card [CARD NUMBER] exp"], // non-breaking spaces
  ["card 4111\u20131111\u20131111\u20131111", "card [CARD NUMBER]"], // en dashes
  ["card 4111\u20111111\u20111111\u20111111", "card [CARD NUMBER]"], // non-breaking hyphens
  ["card 4111\u202f1111\u202f1111\u202f1111", "card [CARD NUMBER]"], // narrow no-break spaces
  ["card 4111\t1111\t1111\t1111", "card [CARD NUMBER]"],
  ["card 4111\u00a0-1111 1111 1111 x", "card 4111\u00a0-1111 1111 1111 x"], // two separators end the chain
  ["card 4111  1111 1111 1111 x", "card 4111  1111 1111 1111 x"], // a double space ends the chain: 4 and 12 digits
  ["pay 12 4111 1111 1111 1111 x", "pay 12 [CARD NUMBER] x"], // card behind another number
  // Rule 3: 7 to 12 digits, 30 characters
  ["a/c 123456789012 x", "a/c [ACCOUNT NUMBER] x"],
  ["A/C 123456 x", "A/C 123456 x"], // 6 digits
  ["account 1234567890123 x", "account [NUMBER] x"], // 13 digits is not 7 to 12
  ["ACCOUNT number is 1234567", "ACCOUNT number is [ACCOUNT NUMBER]"],
  ["acc" + " ".repeat(30) + "1234567", "acc" + " ".repeat(30) + "[ACCOUNT NUMBER]"],
  ["acc" + " ".repeat(31) + "1234567", "acc" + " ".repeat(31) + "1234567"],
  ["accountant 1234567", "accountant 1234567"], // whole words only
  ["rek 12345678", "rek [ACCOUNT NUMBER]"],
  // Rule 4: 4 to 8 digits, 40 characters
  ["pin 1234", "pin [CODE]"],
  ["PIN: 12345678", "PIN: [CODE]"],
  ["pin 123", "pin 123"],
  ["pin 123456789", "pin [NUMBER]"], // 9 digits is not 4 to 8
  ["One-Time Pin 123456", "One-Time Pin [CODE]"],
  ["one time pin 123456", "one time pin [CODE]"],
  ["Verification code: 123456", "Verification code: [CODE]"],
  ["security code 1234", "security code [CODE]"],
  ["code" + " ".repeat(40) + "1234", "code" + " ".repeat(40) + "[CODE]"],
  ["code" + " ".repeat(41) + "1234", "code" + " ".repeat(41) + "1234"],
  ["passcode 1234", "passcode [PASSWORD]"], // passcode is not the keyword code; a space and a digit are enough for rule 5
  ["pinned 1234", "pinned 1234"],
  ["OTP123456", "OTP[CODE]"], // digits do not make a keyword a different word
  ["ab123456789pin 1234", "ab[NUMBER]pin [CODE]"],
  ["code 12 3456", "code [CODE]"],
  // Rule 5
  ["passcode = 4321x", "passcode = [PASSWORD]"],
  ["Password:   s3cret! and more", "Password:   [PASSWORD] and more"],
  ["password hunter2", "password [PASSWORD]"], // a space is a separator when the token has a digit
  ["password:\nhunter2", "password:\n[PASSWORD]"], // any whitespace, a line break included
  ["Password is\r\n  hunter2 ok", "Password is\r\n  [PASSWORD] ok"],
  ["password\n: hunter2", "password\n: [PASSWORD]"],
  ["WAGWOORD: Geheim", "WAGWOORD: [PASSWORD]"],
  // Rule 6
  ["ref 12345678 x", "ref 12345678 x"], // 8 digits
  ["ref 123456789 x", "ref [NUMBER] x"],
  ["ref 12345678901234567890 x", "ref [NUMBER] x"],
  // Order: a code keyword in the text is read before rule 6
  ["pin 12345678 and 123456789", "pin [CODE] and [NUMBER]"],
  ["", ""],
];

test.each(edge)("edge mask(%p)", (input, expected) => {
  expect(mask(input)).toBe(expected);
  expect(mask(mask(input))).toBe(expected);
});

// Long whitespace runs must not make a rule quadratic.
test.each(["Your password is", "password:", "password = ", "acc", "otp", "pin 1234"])("fast on long whitespace after %p", (head) => {
  const text = head + " ".repeat(20000);
  const start = performance.now();
  mask(text);
  expect(performance.now() - start).toBeLessThan(200);
});

// C1 of the final review: everyday mail that reached the model unmasked, and readable mail that must stay readable.
const c1: [string, string][] = [
  // Accounts: grouped digits, plural keywords, and a date is not an account number.
  ["Account number: 62 8123 4567 8", "Account number: [ACCOUNT NUMBER]"],
  ["Account number: 6281-234-567", "Account number: [ACCOUNT NUMBER]"],
  ["Acc no 1234 567 890", "Acc no [ACCOUNT NUMBER]"],
  ["FNB Account: 628 123 456 78", "FNB Account: [ACCOUNT NUMBER]"],
  ["Accounts: 62812345", "Accounts: [ACCOUNT NUMBER]"],
  ["Rekeninge 1234 5678", "Rekeninge [ACCOUNT NUMBER]"],
  ["Account statement for 2026-12-14", "Account statement for 2026-12-14"],
  ["Account opened 14-12-2026", "Account opened 14-12-2026"],
  ["Account 1234567 dated 2026-12-14", "Account [ACCOUNT NUMBER] dated 2026-12-14"],
  // Codes: a strong keyword anywhere masks every 4 to 8 digit group in the mail.
  ["Enter this verification code to finish signing in. It expires in ten minutes.\n\n482913", "Enter this verification code to finish signing in. It expires in ten minutes.\n\n[CODE]"],
  ["Your one-time password is 482913", "Your one-time password is [CODE]"],
  ["482913\n\nThis is your OTP. Do not share it with anyone, not even the bank.", "[CODE]\n\nThis is your OTP. Do not share it with anyone, not even the bank."],
  ["Your codes are 482913 and 559201", "Your codes are [CODE] and [CODE]"],
  ["Your sign-in code is below." + " ".repeat(60) + "482 913", "Your sign-in code is below." + " ".repeat(60) + "[CODE]"],
  ["Login code\n\n" + "x".repeat(80) + "\n\n48291327", "Login code\n\n" + "x".repeat(80) + "\n\n[CODE]"],
  // Bare "code" in the body keeps its 40-character window.
  ["Use promo code SUMMER at checkout. Order 1234 ships from our store at 99 Long Street, " + "x".repeat(40) + " 2196", "Use promo code SUMMER at checkout. Order [CODE] ships from our store at 99 Long Street, " + "x".repeat(40) + " 2196"],
  // Letter-and-digit codes right after a code keyword.
  ["Verification code: XK42PQ", "Verification code: [CODE]"],
  ["Your code: A7F-9KQ", "Your code: [CODE]"],
  ["Your code is\nAB12CD.", "Your code is\n[CODE]."],
  ["Security code - 9KQ7", "Security code - [CODE]"],
  ["The code is valid for ten minutes", "The code is valid for ten minutes"],
  // Passwords: more keywords and separators, a token with a digit or a symbol.
  ["Temporary password\nhunter2X!", "Temporary password\n[PASSWORD]"],
  ["Your password has been set to hunter2X!", "Your password has been set to [PASSWORD]"],
  ["Password set to Tr0ub4dor", "Password set to [PASSWORD]"],
  ["Password hunter2X!", "Password [PASSWORD]"],
  ["Username: jo\nPassword - hunter2X!", "Username: jo\nPassword - [PASSWORD]"],
  ["passwd: hunter2X", "passwd: [PASSWORD]"],
  ["pwd: hunter2X", "pwd: [PASSWORD]"],
  ["Passwords: hunter2X", "Passwords: [PASSWORD]"],
  ["Password (temporary): hunter2X", "Password (temporary): [PASSWORD]"],
  ["Wagwoord - geheim#1", "Wagwoord - [PASSWORD]"],
  ["Your password must contain 8 characters", "Your password must contain 8 characters"],
  ["Forgot your password? Reset it from the sign-in page.", "Forgot your password? Reset it from the sign-in page."],
  ["This file is password-protected.", "This file is password-protected."],
  // Cards with dots.
  ["4111.1111.1111.1111", "[CARD NUMBER]"],
  ["Card 4111.1111.1111.1112 fails Luhn", "Card 4111.1111.1111.1112 fails Luhn"],
  // Links keep their scheme and host only.
  ["Reset here https://example.test/reset?token=eyJhbGciOiJIUzI1NiJ9abc", "Reset here https://example.test"],
  ["Sign in [https://login.example.test/magic?t=abcdef123]", "Sign in [https://login.example.test]"],
  ["(see https://user:secret@example.test:8443/a/b#frag).", "(see https://example.test:8443)."],
  ["Open http://example.test/x\nthen", "Open http://example.test\nthen"],
  // Readable counter-examples.
  ["Invoice INV-2026-0147 for R12 500.00 is due on 2026-12-31. Thank you for your business.", "Invoice INV-2026-0147 for R12 500.00 is due on 2026-12-31. Thank you for your business."],
  ["Meet at 99 Long Street, Cape Town 8001 on 14-12-2026 at 10:00", "Meet at 99 Long Street, Cape Town 8001 on 14-12-2026 at 10:00"],
  ["Postal code 2196", "Postal code [CODE]"],
];

test.each(c1)("C1 mask(%p)", (input, expected) => {
  expect(mask(input)).toBe(expected);
  expect(mask(mask(input))).toBe(expected);
});

test("subject and text are masked as one: a keyword in either reaches the other", () => {
  expect(maskMail("Your one-time PIN", "Hi Jo,\n\n482913\n\nIt expires in five minutes.")).toEqual(["Your one-time PIN", "Hi Jo,\n\n[CODE]\n\nIt expires in five minutes."]);
  expect(maskMail("Your password", "hunter2X!\n\nChange it after you sign in.")).toEqual(["Your password", "[PASSWORD]\n\nChange it after you sign in."]);
  expect(maskMail("Account 62 8123 4567 8 statement", "Your statement is ready.")).toEqual(["Account [ACCOUNT NUMBER] statement", "Your statement is ready."]);
});

test("a bare code keyword in the subject masks every 4 to 8 digit group in the mail", () => {
  const text = "Enter the number below on the sign-in page." + " ".repeat(60) + "482913";
  expect(maskMail("Your code", text)).toEqual(["Your code", "Enter the number below on the sign-in page." + " ".repeat(60) + "[CODE]"]);
  // In the body, a bare "code" keeps its window: a postal code does not blank the mail.
  expect(maskMail("Delivery update", "Postal code 2196. Order 12345678 ships " + "x".repeat(60) + " 2026")).toEqual(["Delivery update", "Postal code [CODE]. Order [CODE] ships " + "x".repeat(60) + " 2026"]);
});

test("maskMail is idempotent and keeps the split", () => {
  for (const [s, t] of [["Your code", "482913"], ["Re: invoice 1234", "Account 62 8123 4567 8"], ["", "Your OTP is 482913"], ["Your OTP", ""]]) {
    const once = maskMail(s, t);
    expect(maskMail(...once)).toEqual(once);
  }
});

test.each(["https://", "Your code:", "Password -", "Password (", "account"])("fast on a long run after %p", (head) => {
  for (const tail of [" ".repeat(20000), "a".repeat(20000), "1 ".repeat(10000), ")".repeat(20000)]) {
    const start = performance.now();
    maskMail(head, head + tail);
    expect(performance.now() - start).toBeLessThan(200);
  }
});

// Found by attacking the rules with made-up mails.
const attack: [string, string, [string, string]][] = [
  ["Security alert", "Your temporary password is below:\n\nhunter2X!\n\nChange it after signing in.", ["Security alert", "Your temporary password is [PASSWORD]\n\n[PASSWORD]\n\nChange it after signing in."]],
  ["Your code", "Use the code below to sign in.\n\n  AB12CD  \n\nIt expires soon.", ["Your code", "Use the code below to sign in.\n\n  [CODE]  \n\nIt expires soon."]],
  ["Credentials", "user: jo\npass: hunter2X!", ["Credentials", "user: jo\npass: [PASSWORD]"]],
  ["Login attempt", "Enter 482913 to continue", ["Login attempt", "Enter [CODE] to continue"]],
  ["Verify your email", "Enter 4829 on the page.", ["Verify your email", "Enter [CODE] on the page."]],
  // An OTP mail keeps its amounts and dates readable.
  ["", "Your one-time pin (OTP) for R1 250.00 at Example Shop is 48291327. Ref 2026-12-14.", ["", "Your one-time pin (OTP) for R1 250.00 at Example Shop is [CODE]. Ref 2026-12-14."]],
  // A bank statement keeps its balances.
  ["Your statement", "Your statement for account 1234 5678 90 is attached.\nClosing balance R1 250 000.00\nCall 0860 123 456.", ["Your statement", "Your statement for account [ACCOUNT NUMBER] is attached.\nClosing balance R1 250 000.00\nCall 0860 123 456."]],
  ["Banking details", "Bank: Example Bank\nAcc No.\n62812345678\nType: Cheque", ["Banking details", "Bank: Example Bank\nAcc No.\n[ACCOUNT NUMBER]\nType: Cheque"]],
  ["Wi-Fi details", "Network: ExampleGuest\nPassword: Welcome2026!", ["Wi-Fi details", "Network: ExampleGuest\nPassword: [PASSWORD]"]],
  ["Meeting", "Meeting ID 812 3456 7890\nPasscode 4829AB", ["Meeting", "Meeting ID 812 3456 7890\nPasscode [PASSWORD]"]],
  // Readable: a password notice with no password in it, and a code keyword with prose after it.
  ["Your password was changed", "Your password was changed on 14 Dec 2026 at 07:42. If this was not you, contact us.", ["Your password was changed", "Your password was changed on 14 Dec 2026 at 07:42. If this was not you, contact us."]],
  ["Day pass", "Your day pass is valid until Friday.", ["Day pass", "Your day pass is valid until Friday."]],
];
test.each(attack)("attack maskMail(%p, %p)", (s, t, expected) => {
  expect(maskMail(s, t)).toEqual(expected);
  expect(maskMail(...expected)).toEqual(expected);
});

// Fixes 2: bold labels, words between the keyword and the password, and more code words.
const fix2: [string, string, [string, string]][] = [
  ["Logins", "*Password:* hunter2X!", ["Logins", "Password: [PASSWORD]"]],
  ["Logins", "*Password*: hunter2X!", ["Logins", "Password: [PASSWORD]"]],
  ["Logins", "_Password:_ hunter2X!", ["Logins", "Password: [PASSWORD]"]],
  ["Logins", "__Password__: hunter2X!", ["Logins", "Password: [PASSWORD]"]],
  ["Your login", "*Code:* XK42PQ", ["Your login", "Code: [CODE]"]],
  ["Files", "The password for the file is hunter3Y!", ["Files", "The password for the file is [PASSWORD]"]],
  ["Portal", "Password for the portal: Tq7mPx2a", ["Portal", "Password for the portal: [PASSWORD]"]],
  ["Portal", "Your new password will be Tq7mPx2a.", ["Portal", "Your new password will be [PASSWORD]."]],
  ["Portal", "Your password has been changed to Tq7mPx2a.", ["Portal", "Your password has been changed to [PASSWORD]."]],
  // Links and mail addresses near a password word stay (a link is already cut to its host).
  ["Portal", "Your password reset link: https://a1.example.test/r/abc123", ["Portal", "Your password reset link: https://a1.example.test"]],
  ["Portal", "The password for jo2@example.test was reset.", ["Portal", "The password for jo2@example.test was reset."]],
  // Readable: no password in them.
  ["Security", "Your password was changed on 14 December 2026", ["Security", "Your password was changed on 14 December 2026"]],
  ["Security", "Your password must contain 8 characters", ["Security", "Your password must contain 8 characters"]],
  // Arithmetic and snake_case are not bold.
  ["Sums", "5 * 3 = 15 and file_name_2", ["Sums", "5 * 3 = 15 and file_name_2"]],
  // More code words: confirm and activate in the subject, kode, and sign-in words in the body.
  ["Confirm your account", "Your code is below." + " ".repeat(60) + "482913", ["Confirm your account", "Your code is below." + " ".repeat(60) + "[CODE]"]],
  ["Activate your account", "Enter this on the page:" + " ".repeat(60) + "482913", ["Activate your account", "Enter this on the page:" + " ".repeat(60) + "[CODE]"]],
  ["Hello", "Use 482913 to sign in", ["Hello", "Use [CODE] to sign in"]],
  ["Hallo", "Jou kode is 482913", ["Hallo", "Jou kode is [CODE]"]],
  ["Hallo", "Jou kode: AB12CD", ["Hallo", "Jou kode: [CODE]"]],
  // An amount right after a keyword is not a code or a password, so a second pass uncovers nothing.
  ["Payment", "Your OTP: R500.00 at Example Shop. Your OTP for R500 is 482913.", ["Payment", "Your OTP: R500.00 at Example Shop. Your OTP for R500 is [CODE]."]],
  ["Payment", "Password R500 62 8123 4567 8", ["Payment", "Password R500 62 8123 4567 8"]],
  // A plain word after a keyword does not hide the next keyword's code.
  ["Hallo", "Jou kode kode: AB12CD", ["Hallo", "Jou kode kode: [CODE]"]],
];
test.each(fix2)("fixes 2 maskMail(%p, %p)", (s, t, expected) => {
  expect(maskMail(s, t)).toEqual(expected);
  expect(maskMail(...expected)).toEqual(expected);
});

test.each(["*Password:* ", "The password for the file is ", "Use ", "_"])("still fast on a long run after %p", (head) => {
  for (const tail of [" ".repeat(20000), "a1".repeat(10000), "*".repeat(20000), "_a".repeat(10000)]) {
    const start = performance.now();
    maskMail(head, head + tail);
    expect(performance.now() - start).toBeLessThan(200);
  }
});

// Fixes 3: after ":", "=" or "is" a password is masked even when it looks like an amount; amounts elsewhere stay.
const fix3: [string, string, [string, string]][] = [
  ["Logins", "Password: R4829", ["Logins", "Password: [PASSWORD]"]],
  ["Logins", "Password: R2024!", ["Logins", "Password: [PASSWORD]"]],
  ["Logins", "Your password is $4829", ["Logins", "Your password is [PASSWORD]"]],
  ["Logins", "pwd=USD4829", ["Logins", "pwd=[PASSWORD]"]],
  // The digits joined to it go with it, so a second pass uncovers nothing.
  ["Your OTP", "Password: R4829 62 8123 4567 8", ["Your OTP", "Password: [PASSWORD]"]],
  ["Invoice", "The total is R4829. Pay R2024 by Friday.", ["Invoice", "The total is R4829. Pay R2024 by Friday."]],
  ["Payment", "Password R500 62 8123 4567 8", ["Payment", "Password R500 62 8123 4567 8"]],
  // Found by fuzzing: a card glued by a dash to the digits after an amount-like password.
  ["Logins", "Password: $4829 2026-12-14 482913 62 8123", ["Logins", "Password: [PASSWORD]-[CARD NUMBER]"]],
];
test.each(fix3)("fixes 3 maskMail(%p, %p)", (s, t, expected) => {
  expect(maskMail(s, t)).toEqual(expected);
  expect(maskMail(...expected)).toEqual(expected);
});
