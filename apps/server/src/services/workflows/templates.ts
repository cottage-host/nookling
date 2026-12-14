import { asc, eq } from "drizzle-orm";
import { nanoid } from "nanoid";
import { db, schema } from "../../db/index.js";
import type { TriggerGroup } from "./catalog.js";
import type { Definition, Rule, Step } from "./definition.js";

/**
 * Ready-made workflows to start from, as Intercom offers. Ids of things the workspace
 * names itself (teams, boards, tags) are left for the builder to fill in, except where one
 * choice is obvious (the "done" feedback status).
 */

type Lookups = { doneStatusId: string | null };
type Template = {
  id: string;
  group: TriggerGroup;
  name: string;
  description: string;
  build: (l: Lookups) => Definition;
};

const id = () => nanoid(10);
const step = (type: string, params: Record<string, unknown> = {}, extra: Partial<Step> = {}): Step => ({ id: id(), type, params, ...extra });
const all = (...rules: Rule[]) => ({ match: "all" as const, rules });
const any = (...rules: Rule[]) => ({ match: "any" as const, rules });

export const TEMPLATES: Template[] = [
  {
    id: "triage",
    group: "Conversations",
    name: "Ask what the conversation is about",
    description: "Reply buttons sort new conversations and send each kind to the right team.",
    build: () => ({
      trigger: { type: "conversation.first_message", config: {} },
      when: all({ field: "conversation.channel", op: "is", value: ["chat"] }),
      steps: [
        step(
          "reply_buttons",
          {
            body: "Thanks for getting in touch, {first_name|there}! What can we help with?",
          },
          {
            buttons: [
              {
                id: id(),
                label: "Billing",
                steps: [
                  step("tag_conversation", { tagId: "" }),
                  step("assign_team", { teamId: "" }),
                  step("send_message", {
                    body: "Got it. Someone from billing will be with you shortly.",
                  }),
                ],
              },
              {
                id: id(),
                label: "Technical issue",
                steps: [
                  step("assign_team", { teamId: "" }),
                  step("send_message", {
                    body: "Thanks! An engineer will take a look. Anything you can share (screenshots, steps) helps.",
                  }),
                ],
              },
              {
                id: id(),
                label: "Something else",
                steps: [
                  step("send_message", {
                    body: "No problem. Tell us a bit more and the team will reply soon.",
                  }),
                ],
              },
            ],
          },
        ),
      ],
    }),
  },
  {
    id: "route-keywords",
    group: "Conversations",
    name: "Route conversations by what they say",
    description: "Branch on the first message and assign billing or bug reports to the right team.",
    build: () => ({
      trigger: { type: "conversation.first_message", config: {} },
      when: all(),
      steps: [
        step(
          "branches",
          {},
          {
            branches: [
              {
                id: id(),
                name: "Billing",
                when: any(
                  { field: "message.body", op: "contains", value: "invoice" },
                  { field: "message.body", op: "contains", value: "refund" },
                  { field: "message.body", op: "contains", value: "billing" },
                ),
                steps: [step("assign_team", { teamId: "" })],
              },
              {
                id: id(),
                name: "Bug report",
                when: any(
                  { field: "message.body", op: "contains", value: "error" },
                  { field: "message.body", op: "contains", value: "broken" },
                  { field: "message.body", op: "contains", value: "bug" },
                ),
                steps: [step("assign_team", { teamId: "" }), step("set_priority", { priority: true })],
              },
            ],
            otherwise: [],
          },
        ),
      ],
    }),
  },
  {
    id: "vip",
    group: "Conversations",
    name: "Prioritize your biggest customers",
    description: "Conversations from companies above a monthly spend are marked priority and go to a dedicated team.",
    build: () => ({
      trigger: { type: "conversation.first_message", config: {} },
      when: all({ field: "company.monthly_spend", op: "gte", value: 1000 }),
      steps: [
        step("set_priority", { priority: true }),
        step("assign_team", { teamId: "" }),
        step("add_note", {
          body: "VIP: {company.name} ({company.plan|no plan}). Reply within the hour.",
        }),
      ],
    }),
  },
  {
    id: "outage",
    group: "Status",
    name: "Tell customers about an ongoing outage",
    description: "While an incident is open on the status page, new conversations get a heads-up with a link to it.",
    build: () => ({
      trigger: { type: "conversation.first_message", config: {} },
      when: all({ field: "status.active_incident", op: "is_true" }),
      steps: [
        step("send_message", {
          body: "Hi {first_name|there}, we're currently working on an issue that may be affecting you. Follow along on our status page: {status.url}\n\nWe'll still reply to your message as soon as we can.",
        }),
        step("tag_conversation", { tagId: "" }),
      ],
    }),
  },
  {
    id: "auto-close",
    group: "Conversations",
    name: "Close conversations when the customer goes quiet",
    description: "Two days after your last reply with no answer, check in and close the conversation.",
    build: () => ({
      trigger: {
        type: "conversation.customer_unresponsive",
        config: { minutes: 2880 },
      },
      when: all({ field: "conversation.is_ticket", op: "is_false" }),
      steps: [
        step("send_message", {
          body: "We haven't heard back, so we'll close this for now. Just reply if you still need help, {first_name|there}!",
        }),
        step("close"),
      ],
    }),
  },
  {
    id: "escalate",
    group: "Conversations",
    name: "Escalate when a customer is left waiting",
    description: "After an hour without a reply, mark the conversation as priority and notify the assignee.",
    build: () => ({
      trigger: {
        type: "conversation.teammate_unresponsive",
        config: { minutes: 60 },
      },
      when: all(),
      steps: [
        step("set_priority", { priority: true }),
        step("notify_teammate", {
          userId: "",
          subject: "Waiting for a reply: {conversation.number}",
          body: "{contact.name|A customer} has been waiting over an hour.\n\n{conversation.url}",
        }),
      ],
    }),
  },
  {
    id: "bad-rating",
    group: "Conversations",
    name: "Follow up on poor ratings",
    description: "When a customer rates a conversation 1 or 2, reopen it and let the assignee know.",
    build: () => ({
      trigger: { type: "conversation.rated", config: {} },
      when: all({ field: "conversation.rating", op: "lte", value: 2 }),
      steps: [
        step("reopen"),
        step("add_note", {
          body: "Rated {conversation.rating} by the customer. Worth a follow-up.",
        }),
        step("notify_teammate", {
          userId: "",
          subject: "Poor rating on {conversation.number}",
          body: "{conversation.url}",
        }),
      ],
    }),
  },
  {
    id: "ticket-ack",
    group: "Tickets",
    name: "Acknowledge new tickets",
    description: "Tell the customer their ticket was received and assign it to a team.",
    build: () => ({
      trigger: { type: "ticket.created", config: {} },
      when: all(),
      steps: [
        step("assign_team", { teamId: "" }),
        step("send_message", {
          body: "Thanks {first_name|there}! We've got your ticket and will keep you posted here.",
        }),
      ],
    }),
  },
  {
    id: "feature-request",
    group: "Feedback",
    name: "Turn feature requests into feedback posts",
    description: "When a customer asks for a feature, log it on a board and send them the link to follow.",
    build: () => ({
      trigger: { type: "conversation.customer_message", config: {} },
      when: any(
        { field: "message.body", op: "contains", value: "feature request" },
        { field: "message.body", op: "contains", value: "would be great if" },
        { field: "message.body", op: "contains", value: "can you add" },
      ),
      steps: [
        step("create_post", {
          boardId: "",
          title: "{conversation.subject|message.body}",
        }),
        step("send_message", {
          body: "Great idea! We've added it to our feedback board, where you can follow it and see when it ships: {post.url}",
        }),
      ],
    }),
  },
  {
    id: "close-the-loop",
    group: "Feedback",
    name: "Tell customers when their request ships",
    description: "When a post created from a conversation is marked done, reply in that conversation.",
    build: (l) => ({
      trigger: {
        type: "feedback.post_status_changed",
        config: { statusIds: l.doneStatusId ? [l.doneStatusId] : [] },
      },
      when: all({ field: "post.from_conversation", op: "is_true" }),
      steps: [
        step("reply_to_source_conversation", {
          body: "Good news, {first_name|there}: “{post.title}”, which you asked us for, is now {post.status}! {post.url}",
        }),
      ],
    }),
  },
  {
    id: "popular-post",
    group: "Feedback",
    name: "Flag popular feedback",
    description: "When a post reaches 25 votes, tag it and tell its owner.",
    build: () => ({
      trigger: { type: "feedback.post_voted", config: {} },
      when: all({ field: "post.votes", op: "eq", value: 25 }),
      steps: [
        step("tag_post", { tag: "popular" }),
        step("notify_teammate", {
          userId: "",
          subject: "“{post.title}” reached {post.votes} votes",
          body: "{post.url}",
        }),
      ],
    }),
  },
  {
    id: "changelog-ships",
    group: "Changelog",
    name: "Complete feedback when a release ships",
    description: "When a changelog entry is published, mark its linked feedback posts as done and tell followers.",
    build: (l) => ({
      trigger: { type: "changelog.entry_published", config: {} },
      when: all({ field: "entry.linked_posts", op: "gt", value: 0 }),
      steps: [
        step("set_linked_posts_status", {
          statusId: l.doneStatusId ?? "",
          message: "Shipped in “{entry.title}”: {entry.url}",
          notify: true,
        }),
      ],
    }),
  },
  {
    id: "incident-alert",
    group: "Status",
    name: "Alert the team about major incidents",
    description: "When a major or critical incident is reported, post to Slack and email the on-call address.",
    build: () => ({
      trigger: { type: "status.incident_created", config: {} },
      when: all({
        field: "incident.impact",
        op: "is",
        value: ["major", "critical"],
      }),
      steps: [
        step("slack_message", {
          channelId: "",
          body: "🚨 *{incident.title}* ({incident.status})\n{incident.url}",
        }),
        step("send_email", {
          to: "",
          subject: "Incident: {incident.title}",
          body: "{incident.url}",
        }),
      ],
    }),
  },
];

export async function buildTemplate(templateId: string) {
  const t = TEMPLATES.find((x) => x.id === templateId);
  if (!t) return null;
  const done = await db.select({ id: schema.postStatuses.id }).from(schema.postStatuses).where(eq(schema.postStatuses.category, "done")).orderBy(asc(schema.postStatuses.position)).limit(1);
  return {
    name: t.name,
    description: t.description,
    definition: t.build({ doneStatusId: done[0]?.id ?? null }),
  };
}

export const templateList = () =>
  TEMPLATES.map(({ id, group, name, description, build }) => ({
    id,
    group,
    name,
    description,
    trigger: build({ doneStatusId: null }).trigger.type,
  }));
