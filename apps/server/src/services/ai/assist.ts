import { getSetting } from "../../lib/settings.js";
import { addMessage } from "../conversations.js";
import { completeJson, completeText, requireAi, type Turn } from "./client.js";
import { knowledgeBlock, searchKnowledge } from "./knowledge.js";
import { customerBlock, transcript, workspaceInstructions } from "./transcript.js";

/** AI for the team: writing actions in the reply box, drafting a reply, summaries and Copilot. */

const workspaceName = async () => (await getSetting("workspace")).name;

/** Run one of the reply box's writing actions on a draft. */
export async function rewrite(input: { text: string; promptId?: string; instruction?: string; conversationId?: string }) {
  const { ai } = await requireAi("compose");
  const prompt = input.promptId ? ai.prompts.find((p) => p.id === input.promptId)?.prompt : input.instruction?.trim();
  if (!prompt) throw new Error("That writing action no longer exists.");
  const context = input.conversationId ? await transcript(input.conversationId, { ai, limit: 12 }).catch(() => null) : null;
  const system = [
    "You rewrite a support teammate's draft reply to a customer. Follow the instruction and return only the rewritten text: no preamble, quotes or explanations.",
    "Keep the meaning, facts, links, names and Markdown formatting. Don't add facts, promises or greetings that weren't there.",
    workspaceInstructions(ai, await workspaceName()),
  ].join("\n\n");
  return completeText({
    system,
    maxTokens: 4000,
    messages: [
      {
        role: "user",
        content: [
          context?.text ? `<conversation>\nThe conversation so far, for context only:\n${context.text}\n</conversation>` : "",
          `<instruction>${prompt}</instruction>`,
          `<draft>\n${input.text}\n</draft>`,
        ]
          .filter(Boolean)
          .join("\n\n"),
      },
    ],
  });
}

/** Draft the next reply to the customer, from the conversation and the knowledge. */
export async function draftReply(conversationId: string, opts: { hint?: string; authorName?: string } = {}) {
  const { ai } = await requireAi("compose");
  const t = await transcript(conversationId, { ai, notes: true, limit: 30 });
  const passages = await searchKnowledge(t.lastCustomer || t.text.slice(-1500), { limit: 6 });
  const system = [
    `You draft replies for a support teammate${opts.authorName ? ` named ${opts.authorName}` : ""} to send to a customer. The teammate reviews the draft before sending.`,
    "Write only the reply text in Markdown, in the customer's language, ready to send. Base facts on the knowledge and the conversation; where something needed is unknown, leave a short [placeholder] for the teammate rather than guessing. Internal notes are for context: never reveal them.",
    workspaceInstructions(ai, await workspaceName()),
  ].join("\n\n");
  const text = await completeText({
    system,
    maxTokens: 4000,
    messages: [
      {
        role: "user",
        content: [
          knowledgeBlock(passages),
          customerBlock(t),
          `<conversation>\n${t.text}\n</conversation>`,
          opts.hint?.trim() ? `<teammate_notes>\nWhat the teammate wants to say (build the reply around this):\n${opts.hint.trim()}\n</teammate_notes>` : "",
          "Draft the next reply to the customer.",
        ]
          .filter(Boolean)
          .join("\n\n"),
      },
    ],
  });
  return { text, sources: [...new Map(passages.filter((p) => p.url).map((p) => [p.url!, { title: p.title, url: p.url }])).values()] };
}

/** Summarize a conversation into an internal note. */
export async function summarize(conversationId: string, userId: string) {
  const { ai } = await requireAi("summarize");
  const t = await transcript(conversationId, { ai, notes: true, limit: 80 });
  if (!t.text) throw new Error("There's nothing to summarize yet.");
  const out = await completeJson<{ issue: string; done: string[]; next: string[] }>({
    system: [
      "You summarize support conversations for teammates picking them up. Be brief and factual; write in English unless the workspace instructions say otherwise.",
      workspaceInstructions(ai, await workspaceName()),
    ].join("\n\n"),
    schema: {
      type: "object",
      properties: {
        issue: { type: "string", description: "The customer's issue or request in one or two sentences." },
        done: { type: "array", items: { type: "string" }, description: "What has happened or been tried so far (short bullets)." },
        next: { type: "array", items: { type: "string" }, description: "What's still open or the next step (short bullets; empty when resolved)." },
      },
      required: ["issue", "done", "next"],
      additionalProperties: false,
    },
    maxTokens: 2000,
    messages: [{ role: "user", content: `${customerBlock(t)}\n\n<conversation>\n${t.text}\n</conversation>\n\nSummarize this conversation.` }],
  });
  const list = (items: string[]) =>
    items
      .filter(Boolean)
      .map((i) => `- ${i}`)
      .join("\n");
  const body = [`**✨ AI summary**`, out.issue.trim(), out.done.length ? `**So far**\n${list(out.done)}` : "", out.next.length ? `**Next**\n${list(out.next)}` : ""].filter(Boolean).join("\n\n");
  const r = await addMessage({ conversationId, authorType: "agent", authorUserId: userId, body, isNote: true });
  return r.dto;
}

/** Copilot: answer a teammate's question about a conversation, from it and the knowledge. */
export async function copilot(conversationId: string | null, turns: Turn[], opts: { authorName?: string } = {}) {
  const { ai } = await requireAi("copilot");
  const question = [...turns].reverse().find((t) => t.role === "user")?.content ?? "";
  if (!question.trim()) throw new Error("Ask a question first.");
  const t = conversationId ? await transcript(conversationId, { ai, notes: true, limit: 40 }) : null;
  const passages = await searchKnowledge(`${question}\n${t?.lastCustomer ?? ""}`, { limit: 6 });
  const system = [
    `You are Copilot, an assistant for ${opts.authorName ? `${opts.authorName}, ` : ""}a support teammate. Answer their questions about the current conversation and the workspace's knowledge.`,
    "Be concise and practical. Base facts on the knowledge and the conversation; say plainly when something isn't covered rather than guessing. When asked to write something for the customer, write it ready to send.",
    workspaceInstructions(ai, await workspaceName()),
  ].join("\n\n");
  // Context goes with the first question, so the later turns stay a plain chat.
  const context = [knowledgeBlock(passages), t ? customerBlock(t) : "", t ? `<conversation>\n${t.text}\n</conversation>` : ""].filter(Boolean).join("\n\n");
  const messages: Turn[] = turns.slice(-12).map((m, i) => (i === 0 && m.role === "user" ? { role: "user", content: `${context}\n\n${m.content}` } : m));
  if (messages[0]?.role !== "user") messages.unshift({ role: "user", content: context });
  const text = await completeText({ system, maxTokens: 4000, messages });
  return { text, sources: [...new Map(passages.map((p) => [`${p.kind}:${p.id}`, { kind: p.kind, title: p.title, url: p.url }])).values()] };
}
