import { describe, expect, it } from "vitest";
import {
  cleanSubject,
  headerLookup,
  htmlToText,
  ignoreReason,
  normalizeMessageId,
  stripQuotedReply,
  subjectConversationNumber,
  threadingKeys,
} from "./parse.js";

const own = "support@acme.test";
const h = (o: Record<string, string>) => headerLookup(o);

describe("ignoreReason", () => {
  it("accepts a normal email", () => {
    expect(ignoreReason(h({ subject: "Help" }), "jane@x.com", own)).toBeNull();
    expect(ignoreReason(h({ "Auto-Submitted": "no" }), "jane@x.com", own)).toBeNull();
    expect(ignoreReason(h({ Precedence: "list" }), "jane@x.com", own)).toBeNull();
  });
  it("drops auto-replies, bulk mail and bounces", () => {
    expect(ignoreReason(h({ "Auto-Submitted": "auto-replied" }), "jane@x.com", own)).toBe("auto-submitted");
    expect(ignoreReason(h({ "X-Autoreply": "yes" }), "jane@x.com", own)).toBe("auto-reply");
    expect(ignoreReason(h({ "X-Autorespond": "x" }), "jane@x.com", own)).toBe("auto-reply");
    expect(ignoreReason(h({ precedence: "Bulk" }), "jane@x.com", own)).toBe("precedence bulk");
    expect(ignoreReason(h({ precedence: "junk" }), "jane@x.com", own)).toBe("precedence junk");
    expect(ignoreReason(h({}), "MAILER-DAEMON@mx.example.com", own)).toBe("bounce");
    expect(ignoreReason(h({}), "postmaster@x.com", own)).toBe("bounce");
    expect(ignoreReason(h({ "content-type": "multipart/report; report-type=delivery-status" }), "a@b.c", own)).toBe("delivery report");
  });
  it("drops our own mail", () => {
    expect(ignoreReason(h({}), "Support@Acme.test", own)).toBe("sent by us");
    expect(ignoreReason(h({}), null, own)).toBe("no sender");
  });
  it("reads mailparser-style structured header values", () => {
    const map = new Map<string, unknown>([["content-type", { value: "multipart/report", params: {} }]]);
    expect(ignoreReason(headerLookup(map), "a@b.c", own)).toBe("delivery report");
  });
});

describe("threading keys", () => {
  it("orders In-Reply-To first, then References newest to oldest", () => {
    expect(threadingKeys("<c@x>", "<a@x> <b@x>\n <c@x>")).toEqual(["<c@x>", "<b@x>", "<a@x>"]);
    expect(threadingKeys(undefined, ["<a@x>", "<b@x>"])).toEqual(["<b@x>", "<a@x>"]);
    expect(threadingKeys("c@x", null)).toEqual(["<c@x>"]);
    expect(threadingKeys(null, undefined)).toEqual([]);
  });
  it("normalizes ids", () => {
    expect(normalizeMessageId(" abc@x ")).toBe("<abc@x>");
    expect(normalizeMessageId("<abc@x>")).toBe("<abc@x>");
    expect(normalizeMessageId("")).toBeNull();
  });
  it("reads conversation numbers from subjects", () => {
    expect(subjectConversationNumber("Re: Billing question [#123]")).toBe(123);
    expect(subjectConversationNumber("Order #123")).toBeNull();
    expect(cleanSubject("RE: Fwd: Billing question [#12]")).toBe("Billing question");
    expect(cleanSubject("AW: Re: Hallo")).toBe("Hallo");
  });
});

describe("stripQuotedReply", () => {
  it("strips Gmail quotes", () => {
    const t = "Thanks, that worked!\n\nOn Mon, Jan 1, 2024 at 10:00 AM Ann from Acme <support@acme.test> wrote:\n> Try restarting it.\n> \n";
    expect(stripQuotedReply(t)).toBe("Thanks, that worked!");
  });
  it("strips wrapped Gmail attributions", () => {
    const t = "Great.\n\nOn Mon, Jan 1, 2024 at 10:00 AM Ann from Acme <\nsupport@acme.test> wrote:\n\n> old";
    expect(stripQuotedReply(t)).toBe("Great.");
  });
  it("strips Apple Mail quotes", () => {
    const t = "Sounds good\r\n\r\n> On 1 Jan 2024, at 10:00, Ann <support@acme.test> wrote:\r\n> \r\n> Hi\r\n";
    expect(stripQuotedReply(t)).toBe("Sounds good");
  });
  it("strips Outlook header blocks", () => {
    const t = "Here is the log.\n\n________________________________\nFrom: Ann <support@acme.test>\nSent: Monday, January 1, 2024 10:00\nTo: Jane\nSubject: Re: Help\n\nOld text";
    expect(stripQuotedReply(t)).toBe("Here is the log.");
    const t2 = "Ok.\n\nFrom: Ann <support@acme.test>\nSent: Monday\nTo: Jane\n\nOld";
    expect(stripQuotedReply(t2)).toBe("Ok.");
    const t3 = "Yes\n\n-----Original Message-----\nFrom: x\nquoted";
    expect(stripQuotedReply(t3)).toBe("Yes");
  });
  it("strips other languages", () => {
    expect(stripQuotedReply("Danke\n\nAm 01.01.2024 um 10:00 schrieb Ann <a@b.c>:\n> Hallo")).toBe("Danke");
    expect(stripQuotedReply("Merci\n\nLe lun. 1 janv. 2024 à 10:00, Ann <a@b.c> a écrit :\n> Bonjour")).toBe("Merci");
  });
  it("strips signatures", () => {
    expect(stripQuotedReply("It's broken again.\n\n-- \nJane Doe\nCEO, Example")).toBe("It's broken again.");
    expect(stripQuotedReply("Yes please\n\nSent from my iPhone")).toBe("Yes please");
    expect(stripQuotedReply("Yes\n\nGet Outlook for iOS")).toBe("Yes");
  });
  it("keeps inline quotes followed by an answer", () => {
    const t = "> Which version?\n2.4.1\n\nThanks";
    expect(stripQuotedReply(t)).toBe(t);
  });
  it("keeps the original when stripping leaves nothing", () => {
    const t = "> just a quote";
    expect(stripQuotedReply(t)).toBe(t);
  });
  it("leaves normal messages alone", () => {
    const t = "Hi,\n\nOn our pricing page the button is broken.\nCan you check?\n\nJane";
    expect(stripQuotedReply(t)).toBe(t);
  });
});

describe("htmlToText", () => {
  it("converts basic formatting and links", () => {
    const html = `<html><head><style>p{}</style></head><body><p>Hello <b>there</b>,</p><p>See <a href="https://x.com/a">the docs</a>.<br>Thanks</p><ul><li>One</li><li>Two</li></ul></body></html>`;
    expect(htmlToText(html)).toBe("Hello **there**,\n\nSee [the docs](https://x.com/a).\nThanks\n\n- One\n- Two");
  });
  it("drops Gmail and Outlook quoted sections", () => {
    const gmail = `<div dir="ltr">New reply</div><br><div class="gmail_quote"><div>On Mon wrote:</div><blockquote>old</blockquote></div>`;
    expect(htmlToText(gmail, { dropQuotes: true })).toBe("New reply");
    const outlook = `<div>Reply here</div><div id="appendonsend"></div><hr><div id="divRplyFwdMsg">From: x</div><div>old</div>`;
    expect(htmlToText(outlook, { dropQuotes: true })).toBe("Reply here");
  });
  it("decodes entities", () => {
    expect(htmlToText("<p>Tom &amp; Jerry &lt;3&nbsp;&#8364;</p>")).toBe("Tom & Jerry <3 €");
  });
});
