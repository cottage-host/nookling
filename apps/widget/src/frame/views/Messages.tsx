import { useEffect } from "preact/hooks";
import { useStore } from "../store";
import { useTick } from "../hooks";
import { ago, plainText } from "../format";
import { AiAvatar, Avatar, AvatarStack, Empty, Icon, Spinner, ViewHeader } from "../ui";
import { StateChip } from "./Tickets";

export function Messages() {
  const s = useStore();
  useTick();
  useEffect(() => {
    s.refreshConversations();
  }, []);
  const list = s.conversations;

  return (
    <div class="view">
      <ViewHeader center title="Messages" onClose={s.close} />
      <div class="scroll">
        {!list ? (
          <div class="center-pad">
            <Spinner />
          </div>
        ) : list.length === 0 ? (
          <Empty icon={<Icon.messages size={32} />} title="No messages" text="Messages from the team will be shown here" />
        ) : (
          <ul class="conv-list">
            {list.map((c) => {
              const m = c.lastMessage;
              const preview = plainText(m.body) || (m.attachments[0] ? `📎 ${m.attachments[0].filename}` : "");
              const who = m.author.type === "contact" ? "You" : m.author.type === "system" ? s.boot.settings.workspace.name : m.author.name;
              const ai = !c.agent && c.aiState === "active" ? s.boot.settings.aiAgent : null;
              const name = c.agent?.name ?? ai?.name ?? s.boot.settings.workspace.name;
              return (
                <li key={c.id}>
                  <button type="button" class={`conv-row${c.unreadCount ? " unread" : ""}`} onClick={() => s.push({ name: "conversation", id: c.id })}>
                    {c.agent ? <Avatar name={c.agent.name} url={c.agent.avatarUrl} size={40} /> : ai ? <AiAvatar name={ai.name} url={ai.avatarUrl} size={40} /> : <TeamAvatar />}
                    <span class="conv-text">
                      <span class="conv-top">
                        <span class="conv-name">{c.ticket ? `${c.ticket.type?.icon ?? "🎫"} ${c.ticket.title}` : name}</span>
                        <span class="conv-time">{ago(c.lastMessageAt)}</span>
                      </span>
                      <span class="conv-bottom">
                        <span class="conv-preview">
                          {m.author.type === "contact" ? `You: ${preview}` : c.ticket ? `${who}: ${preview}` : preview}
                          {c.status === "closed" && !c.ticket ? " · Closed" : ""}
                        </span>
                        {c.unreadCount > 0 && <span class="dot" aria-label={`${c.unreadCount} unread`} />}
                      </span>
                      {c.ticket && (
                        <span class="conv-meta ticket-meta">
                          <StateChip ticket={c.ticket} />
                        </span>
                      )}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <div class="floating-action">
        <button type="button" class="btn-primary" onClick={() => s.push({ name: "conversation" })}>
          Send us a message
          <Icon.sendFilled size={18} />
        </button>
      </div>
    </div>
  );
}

function TeamAvatar() {
  const s = useStore();
  const t = s.boot.team;
  if (!t.length) return <Avatar name={s.boot.settings.workspace.name} url={s.boot.settings.workspace.logoUrl} size={40} />;
  return <AvatarStack team={t.slice(0, 1)} size={40} />;
}
